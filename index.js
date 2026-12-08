// dsh-session-unarchive — host half（纯插件实现，零文件补丁）
//
// 为 dsh Web GUI 补齐「已归档会话 → 只读预览 / 恢复」能力。与旧版（boot-time
// patcher + 文件补丁）不同，本插件不修改任何 dsh 安装文件：
//   - 恢复操作直接调用 workspace registry 的运行时方法（enqueueOperation /
//     requireState / setState，与内置 archiveSession 同构），setState 持久化
//     写盘；随后 apiproxy 的 workspace 流自动检测状态变化并广播
//     host/archived-sessions-changed 事件，内置 UI 与 client store 自动同步。
//   - 提供三个 HTTP 端点（webServer.register，同源 /api/ 前缀）：
//       POST /api/session-unarchive/restore               { sessionId } → 恢复一个会话
//       GET  /api/session-unarchive/list                                → 已归档会话清单
//       GET  /api/session-unarchive/preview?sessionId=...               → 只读预览会话消息
//   - dsh 升级不会覆盖本插件（位于 $DSH_HOME/profiles/web/plugins）。
//     若上游重构 registry 内部方法，端点返回 500 并给出明确提示，不会破坏 dsh。

const PATH_RESTORE = '/api/session-unarchive/restore';
const PATH_LIST = '/api/session-unarchive/list';
const PATH_PREVIEW = '/api/session-unarchive/preview';

const MAX_BODY_BYTES = 16 * 1024;

/** Collect a JSON request body with a hard size cap. */
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (error) {
        reject(new Error(`invalid JSON body: ${error.message}`));
      }
    });
    req.on('error', reject);
  });
}

function writeJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store'
  });
  res.end(body);
}

/** 判断一条消息内容中是否包含工具调用块。 */
function containsToolCall(value, depth = 0) {
  if (depth > 5 || value === null || value === undefined || typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    return value.some((item) => containsToolCall(item, depth + 1));
  }
  const kind = String(value.type ?? value.kind ?? '').toLowerCase();
  if (kind === 'tool_use' || kind === 'tool-call' || kind === 'tool_call' || kind === 'function_call') {
    return true;
  }
  if (Array.isArray(value.tool_calls) && value.tool_calls.length > 0) return true;
  if (Array.isArray(value.toolCalls) && value.toolCalls.length > 0) return true;
  if (Array.isArray(value.content)) return containsToolCall(value.content, depth + 1);
  if (Array.isArray(value.parts)) return containsToolCall(value.parts, depth + 1);
  if (value.message && typeof value.message === 'object') return containsToolCall(value.message, depth + 1);
  if (value.data && typeof value.data === 'object') return containsToolCall(value.data, depth + 1);
  return false;
}

/** 从各种可能的 DSH 消息/内容块结构中提取纯文本（忽略工具调用、工具结果与思考过程）。 */
function extractTextFromValue(value, depth = 0) {
  if (depth > 6 || value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const parts = [];
    for (const item of value) {
      if (item && typeof item === 'object') {
        const kind = String(item.type ?? item.kind ?? '').toLowerCase();
        if (
          kind === 'tool_use' || kind === 'tool-call' || kind === 'tool_call' ||
          kind === 'function_call' || kind === 'tool_result' || kind === 'tool-result' ||
          kind === 'thinking' || kind === 'reasoning' || kind === 'redacted_thinking'
        ) {
          continue;
        }
      }
      const text = extractTextFromValue(item, depth + 1);
      if (text) parts.push(text);
    }
    return parts.join('\n').trim();
  }
  if (typeof value === 'object') {
    const kind = String(value.type ?? value.kind ?? '').toLowerCase();
    if (
      kind === 'tool_use' || kind === 'tool-call' || kind === 'tool_call' ||
      kind === 'function_call' || kind === 'tool_result' || kind === 'tool-result' ||
      kind === 'thinking' || kind === 'reasoning' || kind === 'redacted_thinking'
    ) {
      return '';
    }
    if (typeof value.text === 'string') return value.text;
    if (typeof value.content === 'string') return value.content;
    if (Array.isArray(value.content)) return extractTextFromValue(value.content, depth + 1);
    if (Array.isArray(value.parts)) return extractTextFromValue(value.parts, depth + 1);
    if (typeof value.message === 'string') return value.message;
    if (value.message && typeof value.message === 'object') return extractTextFromValue(value.message, depth + 1);
    if (value.data && typeof value.data === 'object') return extractTextFromValue(value.data, depth + 1);
  }
  return '';
}

/** 预览中不展示 DSH 注入的系统提示块。 */
function stripSystemPromptBlocks(text) {
  return String(text)
    .replace(/<system-reminder\b[^>]*>[\s\S]*?<\/system-reminder\s*>/gi, '')
    .replace(/<system-prompt\b[^>]*>[\s\S]*?<\/system-prompt\s*>/gi, '')
    .replace(/<system-message\b[^>]*>[\s\S]*?<\/system-message\s*>/gi, '')
    .trim();
}

/** 判断消息是否是系统/开发者元消息，而不是用户可见对话。 */
function isSystemMessage(payload, item, roleRaw) {
  const role = String(roleRaw).toLowerCase();
  if (role.includes('system') || role.includes('developer')) return true;
  const kind = String(payload?.kind ?? payload?.type ?? item?.kind ?? item?.type ?? '').toLowerCase();
  return kind.includes('system') || kind.includes('developer');
}

/**
 * 从 readSurface / readSession 快照中提取只读预览消息列表：
 *   - 保留用户消息；
 *   - 每轮对话只保留 AI 给用户的最终回复，跳过工具调用、工具结果和思考过程。
 */
function extractPreviewMessages(snapshot) {
  const rawList =
    (Array.isArray(snapshot?.surface?.messages) && snapshot.surface.messages) ||
    (Array.isArray(snapshot?.messages) && snapshot.messages) ||
    (Array.isArray(snapshot?.entries) && snapshot.entries) ||
    (Array.isArray(snapshot?.events) && snapshot.events) ||
    [];

  const messages = [];
  let pendingFinalAssistant = null;
  let pendingFallbackAssistant = null;

  const flushAssistant = () => {
    const chosen = pendingFinalAssistant ?? pendingFallbackAssistant;
    if (chosen !== null) {
      messages.push(chosen);
    }
    pendingFinalAssistant = null;
    pendingFallbackAssistant = null;
  };

  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const payload = item.event ?? item.data ?? item;
    const roleRaw =
      payload?.role ??
      item.role ??
      payload?.message?.role ??
      (typeof item.type === 'string' ? item.type : '') ??
      (typeof item.kind === 'string' ? item.kind : '');
    if (isSystemMessage(payload, item, roleRaw)) continue;
    const lower = String(roleRaw).toLowerCase();

    let role = null;
    if (lower === 'user' || lower.includes('user')) {
      role = 'user';
    } else if (lower === 'assistant' || lower.includes('assistant')) {
      role = 'assistant';
    }
    if (role === null) continue;

    const text = stripSystemPromptBlocks(
      extractTextFromValue(payload?.content ?? payload?.message ?? payload ?? item)
    );
    if (!text) continue;

    const timestamp = item.timestamp ?? item.createdAt ?? payload?.timestamp ?? null;

    if (role === 'user') {
      flushAssistant();
      const prev = messages[messages.length - 1];
      if (prev && prev.role === 'user') {
        prev.text = `${prev.text}\n\n${text}`;
      } else {
        messages.push({ role: 'user', text, timestamp });
      }
    } else {
      const hasToolCall = containsToolCall(payload);
      if (!hasToolCall) {
        // 不含工具调用的助手消息视为最终回复（同轮次多条则保留最后一条）
        pendingFinalAssistant = { role: 'assistant', text, timestamp };
      } else {
        // 带工具调用的中间消息仅作兜底（万一整轮没有无工具调用的收尾回复）
        pendingFallbackAssistant = { role: 'assistant', text, timestamp };
      }
    }
  }

  flushAssistant();
  return messages;
}

export const name = 'session-unarchive';

// 硬依赖：等待 webServer（HTTP 路由）与 workspaceRegistry（归档状态）注册
// 后再 apply，避免启动早期 ctx.get 返回 undefined。
export const inject = ['webServer', 'workspaceRegistry'];

export function apply(ctx) {
  const webServer = ctx.get('webServer');
  const registry = ctx.get('workspaceRegistry');
  if (webServer === undefined || registry === undefined) {
    console.warn('[dsh-session-unarchive] webServer/workspaceRegistry unavailable — host half disabled');
    return;
  }

  const registryCapable =
    typeof registry.enqueueOperation === 'function' &&
    typeof registry.requireState === 'function' &&
    typeof registry.setState === 'function';

  // 恢复一个会话：从 registry-global 归档集合移除（id 不在集合中则幂等返回）。
  // 与内置 archiveSession 共用写串行队列与持久化路径；成功后由 apiproxy 的
  // workspace 变更流广播 host/archived-sessions-changed，UI 自动恢复显示。
  async function restoreSession(sessionId) {
    if (!registryCapable) {
      throw new Error(
        'workspace registry no longer exposes enqueueOperation/requireState/setState ' +
        '(dsh 升级改变了内部结构?) — 请升级本插件或反馈上游'
      );
    }
    await registry.enqueueOperation(async () => {
      const state = registry.requireState();
      if (!state.archivedSessionIds.includes(sessionId)) return;
      await registry.setState({
        ...state,
        archivedSessionIds: state.archivedSessionIds.filter((id) => id !== sessionId)
      });
    });
  }

  // 路由注册用 ctx.effect 包裹，返回的 disposer 在插件 stop/update/undefine 时
  // 自动移除路由（避免停用后端点仍生效、或重复注册 duplicate route 报错）。
  ctx.effect(() => webServer.register({
    kind: 'exact',
    path: PATH_RESTORE,
    handler: async (req, res) => {
      try {
        if (req.method !== 'POST') {
          writeJson(res, 405, { ok: false, error: 'method not allowed (use POST)' });
          return;
        }
        const body = await readJsonBody(req);
        const sessionId = body?.sessionId;
        if (typeof sessionId !== 'string' || sessionId.length === 0 || sessionId.length > 200) {
          writeJson(res, 400, { ok: false, error: 'sessionId must be a non-empty string' });
          return;
        }
        await restoreSession(sessionId);
        writeJson(res, 200, { ok: true, archivedSessionIds: [...registry.archivedSessionIds] });
      } catch (error) {
        writeJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    }
  }));

  ctx.effect(() => webServer.register({
    kind: 'exact',
    path: PATH_LIST,
    handler: async (req, res) => {
      try {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          writeJson(res, 405, { ok: false, error: 'method not allowed (use GET)' });
          return;
        }
        const ids = registry.archivedSessionIds ?? [];
        const sessionQuery = ctx.get('sessionQuery');
        const archived = [];
        for (const id of ids) {
          let title;
          try {
            title = await sessionQuery?.readTitle?.(id);
          } catch {
            title = undefined;
          }
          archived.push({ sessionId: id, title: typeof title === 'string' && title.length > 0 ? title : id });
        }
        writeJson(res, 200, { ok: true, archived });
      } catch (error) {
        writeJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    }
  }));

  ctx.effect(() => webServer.register({
    kind: 'exact',
    path: PATH_PREVIEW,
    handler: async (req, res) => {
      try {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          writeJson(res, 405, { ok: false, error: 'method not allowed (use GET)' });
          return;
        }
        const url = new URL(req.url ?? '', 'http://localhost');
        const sessionId = url.searchParams.get('sessionId') ?? '';
        if (sessionId.length === 0 || sessionId.length > 200) {
          writeJson(res, 400, { ok: false, error: 'sessionId query parameter is required' });
          return;
        }
        const sessionQuery = ctx.get('sessionQuery');
        if (!sessionQuery) {
          writeJson(res, 503, { ok: false, error: 'sessionQuery service unavailable' });
          return;
        }

        let title = sessionId;
        try {
          const readTitle = await sessionQuery.readTitle?.(sessionId);
          if (typeof readTitle === 'string' && readTitle.length > 0) title = readTitle;
        } catch {
          // ignore title read failure
        }

        let messages = [];
        if (typeof sessionQuery.readSurface === 'function') {
          try {
            const surface = await sessionQuery.readSurface(sessionId);
            messages = extractPreviewMessages(surface);
          } catch {
            messages = [];
          }
        }
        if (messages.length === 0 && typeof sessionQuery.readSession === 'function') {
          const snapshot = await sessionQuery.readSession(sessionId);
          messages = extractPreviewMessages(snapshot);
        }

        writeJson(res, 200, { ok: true, sessionId, title, messages });
      } catch (error) {
        writeJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    }
  }));

  console.log(`[dsh-session-unarchive] host ready: ${PATH_RESTORE}, ${PATH_PREVIEW} ${registryCapable ? '(registry OK)' : '(registry API MISSING)'}`);
}
