// dsh-session-unarchive — client half（纯插件实现，零文件补丁）
//
// 在侧栏底部（sidebar.footer.action，replaceRisk: none）注册「已归档」按钮，
// 点击展开浮层面板，列出已归档会话：
//   - 点击会话行打开只读预览弹窗（通过 GET /api/session-unarchive/preview 读取历史消息，
//     不恢复归档状态，也不受 DSH 本体 clearArchivedCurrent 拦截）；
//   - 点击「恢复」或预览弹窗中的「恢复并继续对话」后，调用 POST /api/session-unarchive/restore，
//     待归档集合同步后自动切换主界面到恢复后的会话。
//
// 本 bundle 为预构建 CJS 格式（dsh 的 client module 系统约定），只依赖平台
// seed word `react`，不依赖任何其他插件的 client bundle。
window.__ModuleLoader__.load({
	id: "dsh-session-unarchive",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		const react = require("react");
		const { createElement: h, Fragment, useEffect, useMemo, useRef, useState } = react;

		// hover 等内联 style 无法表达的状态，注入一段小样式（dsh client 插件惯例）。
		if (typeof document !== "undefined") {
			let tag = document.querySelector('style[data-plugin-css="dsh-session-unarchive"]');
			if (tag === null) {
				tag = document.createElement("style");
				tag.setAttribute("data-plugin-css", "dsh-session-unarchive");
				document.head.appendChild(tag);
			}
			tag.textContent = [
				".dsh-unarchive-trigger:hover{background:var(--dsw-alias-interactive-bg-hover)!important;color:var(--dsw-alias-label-primary)!important}",
				".dsh-unarchive-row:hover{background:var(--dsw-alias-interactive-bg-hover)!important}",
				".dsh-unarchive-restore:hover{background:var(--dsw-alias-interactive-bg-hover)!important;color:var(--dsw-alias-label-primary)!important;border-color:var(--dsw-alias-border-l3)!important}",
				".dsh-unarchive-close:hover{background:var(--dsw-alias-interactive-bg-hover)!important;color:var(--dsw-alias-label-primary)!important}",
				".dsh-unarchive-tab{cursor:pointer;border:none;border-radius:999px;padding:2px 8px;font-size:11px;line-height:16px;white-space:nowrap;transition:background .1s ease,color .1s ease;background:transparent;color:var(--dsw-alias-label-secondary)}",
				".dsh-unarchive-tab:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}",
				".dsh-unarchive-tab[data-active=\"true\"]{background:var(--dsw-alias-interactive-bg-hover-solid, var(--dsw-alias-interactive-bg-hover));color:var(--dsw-alias-label-primary);font-weight:500}",
				".dsh-unarchive-scroll{scrollbar-width:auto;scrollbar-color:var(--dsw-alias-border-l3) transparent}",
				".dsh-unarchive-scroll::-webkit-scrollbar{width:10px;height:10px}",
				".dsh-unarchive-scroll::-webkit-scrollbar-track{background:transparent}",
				".dsh-unarchive-scroll::-webkit-scrollbar-thumb{background:var(--dsw-alias-border-l3);border-radius:999px;border:2px solid transparent;background-clip:content-box}",
				".dsh-unarchive-scroll::-webkit-scrollbar-thumb:hover{background:var(--dsw-alias-label-secondary);border:2px solid transparent;background-clip:content-box}"
			].join("\n");
		}

		const NS = "sessionUnarchive";
		const zh = {
			"footer.action": "已归档",
			"panel.title": "已归档会话",
			"panel.empty": "没有已归档会话",
			"restore": "恢复",
			"restoring": "恢复中…",
			"restore.error": "恢复失败",
			"search.placeholder": "搜索已归档会话",
			"preview.hint": "点击只读预览会话内容",
			"preview.badge": "已归档 · 只读预览",
			"preview.loading": "正在加载会话内容…",
			"preview.empty": "该会话暂无可展示的文本消息",
			"preview.error": "加载会话内容失败",
			"preview.footer": "可直接浏览历史消息；如需发送新消息，请恢复会话。",
			"preview.restore": "恢复并打开对话",
			"role.user": "我",
			"role.assistant": "助手",
			"close": "关闭",
			"origin.all": "全部",
			"origin.local": "本机",
			"origin.remote": "其他设备"
		};
		const en = {
			"footer.action": "Archived",
			"panel.title": "Archived sessions",
			"panel.empty": "No archived sessions",
			"restore": "Restore",
			"restoring": "Restoring…",
			"restore.error": "Restore failed",
			"search.placeholder": "Search archived sessions",
			"preview.hint": "Click to preview session",
			"preview.badge": "Archived · Read-only",
			"preview.loading": "Loading session messages…",
			"preview.empty": "No text messages in this session",
			"preview.error": "Failed to load session",
			"preview.footer": "Browse history here. Restore the session to send new messages.",
			"preview.restore": "Restore & Open",
			"role.user": "You",
			"role.assistant": "Assistant",
			"close": "Close",
			"origin.all": "All",
			"origin.local": "This device",
			"origin.remote": "Other device"
		};

		async function postRestore(sessionId) {
			const response = await fetch("/api/session-unarchive/restore", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ sessionId })
			});
			const payload = await response.json();
			if (!response.ok || payload?.ok !== true) {
				throw new Error(payload?.error ?? `HTTP ${response.status}`);
			}
			return payload;
		}

		async function fetchPreview(sessionId) {
			const response = await fetch(`/api/session-unarchive/preview?sessionId=${encodeURIComponent(sessionId)}`, {
				method: "GET"
			});
			const payload = await response.json();
			if (!response.ok || payload?.ok !== true) {
				throw new Error(payload?.error ?? `HTTP ${response.status}`);
			}
			return payload;
		}

		/** 归档箱图标（内联 SVG，避免依赖 primitives bundle）。 */
		function ArchiveIcon({ size = 14 }) {
			return h("svg", {
				width: size,
				height: size,
				viewBox: "0 0 16 16",
				fill: "none",
				stroke: "currentColor",
				strokeWidth: 1.4,
				strokeLinecap: "round",
				strokeLinejoin: "round",
				"aria-hidden": true
			}, h("path", { d: "M2.5 5.5h11v8a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-8Z" }),
				h("path", { d: "M1.5 2.5h13v3h-13v-3Z" }),
				h("path", { d: "M6.5 9h3" }));
		}

		/** 恢复箭头图标。 */
		function RestoreIcon({ size = 14 }) {
			return h("svg", {
				width: size,
				height: size,
				viewBox: "0 0 16 16",
				fill: "none",
				stroke: "currentColor",
				strokeWidth: 1.4,
				strokeLinecap: "round",
				strokeLinejoin: "round",
				"aria-hidden": true
			}, h("path", { d: "M2.5 8a5.5 5.5 0 1 1 1.6 3.9" }),
				h("path", { d: "M2.5 13.5v-4h4" }));
		}

		/** 关闭图标。 */
		function CloseIcon({ size = 14 }) {
			return h("svg", {
				width: size,
				height: size,
				viewBox: "0 0 16 16",
				fill: "none",
				stroke: "currentColor",
				strokeWidth: 1.5,
				strokeLinecap: "round",
				"aria-hidden": true
			}, h("path", { d: "M4 4l8 8M12 4l-8 8" }));
		}

		/**
		 * 等待 workspaces.list 中的 archivedSessionIds 移除目标 sessionId 后再打开，
		 * 避免 DSH 本体 clearArchivedCurrent() 在同步前误清空主视图。
		 */
		function waitForUnarchived(ctx, sessionId, timeoutMs = 1500) {
			return new Promise((resolve) => {
				const listStore = ctx.get("workspaces")?.list;
				const isGone = () => {
					const ids = listStore?.getSnapshot?.()?.archivedSessionIds;
					return !Array.isArray(ids) || !ids.includes(sessionId);
				};
				if (!listStore || typeof listStore.subscribe !== "function" || isGone()) {
					resolve();
					return;
				}
				let settled = false;
				let unsub = null;
				const finish = () => {
					if (settled) return;
					settled = true;
					clearTimeout(timer);
					unsub?.();
					resolve();
				};
				const timer = setTimeout(finish, timeoutMs);
				unsub = listStore.subscribe(() => {
					if (isGone()) finish();
				});
			});
		}

		/**
		 * 只读预览弹窗：展示已归档会话的历史消息，底部提供「恢复并打开对话」按钮。
		 */
		function PreviewModal({ session, busy, onClose, onRestore, t }) {
			const [loading, setLoading] = useState(true);
			const [messages, setMessages] = useState([]);
			const [loadError, setLoadError] = useState(null);
			const scrollRef = useRef(null);

			useEffect(() => {
				let cancelled = false;
				setLoading(true);
				setLoadError(null);
				setMessages([]);
				fetchPreview(session.id).then(
					(payload) => {
						if (cancelled) return;
						setMessages(Array.isArray(payload.messages) ? payload.messages : []);
						setLoading(false);
					},
					(cause) => {
						if (cancelled) return;
						setLoadError(`${t("preview.error")}: ${cause instanceof Error ? cause.message : String(cause)}`);
						setLoading(false);
					}
				);
				return () => { cancelled = true; };
			}, [session.id]);

			// 消息加载完成后自动滚动到最底部，直接看到最近的对话。
			useEffect(() => {
				if (loading || messages.length === 0) return;
				const el = scrollRef.current;
				if (el === null) return;
				requestAnimationFrame(() => {
					el.scrollTop = el.scrollHeight;
				});
			}, [loading, messages]);

			useEffect(() => {
				const onKeyDown = (e) => {
					if (e.key === "Escape") onClose();
				};
				window.addEventListener("keydown", onKeyDown);
				return () => window.removeEventListener("keydown", onKeyDown);
			}, [onClose]);

			/** 轻量渲染行内代码、加粗与链接，保持纯 React 元素无 innerHTML。 */
			const renderInline = (text, keyPrefix) => {
				const tokens = String(text).split(/(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g);
				return tokens.map((part, idx) => {
					if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
						return h("code", {
							key: `${keyPrefix}-${idx}`,
							style: {
								padding: "1px 5px",
								borderRadius: 4,
								background: "var(--dsw-alias-bg-module-platform)",
								fontFamily: "var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)",
								fontSize: "0.9em"
							}
						}, part.slice(1, -1));
					}
					if (part.startsWith("**") && part.endsWith("**") && part.length >= 4) {
						return h("strong", { key: `${keyPrefix}-${idx}`, style: { fontWeight: 600 } }, part.slice(2, -2));
					}
					const linkMatch = part.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/);
					if (linkMatch) {
						return h("a", {
							key: `${keyPrefix}-${idx}`,
							href: linkMatch[2],
							target: "_blank",
							rel: "noopener noreferrer",
							style: { color: "var(--dsw-alias-brand-primary, #2563eb)", textDecoration: "underline" }
						}, linkMatch[1]);
					}
					return part;
				});
			};

			const splitTableRow = (line) => {
				const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
				return trimmed.split("|").map((cell) => cell.trim());
			};

			const isTableSeparator = (line) => {
				const trimmed = line.trim();
				if (!trimmed.includes("-")) return false;
				const cells = splitTableRow(trimmed);
				return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c));
			};

			/** 将非代码块文本拆分为表格、标题与普通段落。 */
			const renderTextBlocks = (seg, keyPrefix) => {
				const lines = String(seg).split("\n");
				const nodes = [];
				let textBuf = [];
				const flushText = (idx) => {
					if (textBuf.length === 0) return;
					const content = textBuf.join("\n");
					textBuf = [];
					if (content.trim() === "") return;
					nodes.push(h("div", {
						key: `${keyPrefix}-p-${idx}`,
						style: { whiteSpace: "pre-wrap", wordBreak: "break-word", margin: "4px 0" }
					}, renderInline(content, `${keyPrefix}-in-${idx}`)));
				};

				let i = 0;
				while (i < lines.length) {
					const line = lines[i];
					// Markdown 表格：当前行含 | 且下一行是分隔线
					if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
						flushText(i);
						const headers = splitTableRow(line);
						i += 2;
						const rows = [];
						while (i < lines.length && lines[i].trim() !== "" && lines[i].includes("|")) {
							rows.push(splitTableRow(lines[i]));
							i += 1;
						}
						nodes.push(h("div", {
							key: `${keyPrefix}-tbl-${i}`,
							style: {
								margin: "10px 0",
								overflowX: "auto",
								borderRadius: 8,
								border: "1px solid var(--dsw-alias-border-l1)"
							}
						},
							h("table", {
								style: {
									width: "100%",
									borderCollapse: "collapse",
									fontSize: 13,
									lineHeight: 1.55,
									background: "var(--dsw-alias-bg-layer-1)",
									color: "var(--dsw-alias-label-primary)"
								}
							},
								h("thead", null,
									h("tr", null, headers.map((cell, ci) => h("th", {
										key: ci,
										style: {
											textAlign: "left",
											fontWeight: 600,
											padding: "8px 10px",
											background: "var(--dsw-alias-bg-module-platform)",
											borderBottom: "1px solid var(--dsw-alias-border-l1)",
											borderRight: ci < headers.length - 1 ? "1px solid var(--dsw-alias-border-l1)" : "none",
											whiteSpace: "nowrap"
										}
									}, renderInline(cell, `${keyPrefix}-th-${i}-${ci}`))))
								),
								h("tbody", null, rows.map((row, ri) => h("tr", { key: ri },
									headers.map((_, ci) => h("td", {
										key: ci,
										style: {
											padding: "7px 10px",
											verticalAlign: "top",
											borderBottom: ri < rows.length - 1 ? "1px solid var(--dsw-alias-border-l1)" : "none",
											borderRight: ci < headers.length - 1 ? "1px solid var(--dsw-alias-border-l1)" : "none",
											wordBreak: "break-word"
										}
									}, renderInline(row[ci] ?? "", `${keyPrefix}-td-${i}-${ri}-${ci}`)))
								)))
							)));
						continue;
					}

					// Markdown 标题
					const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
					if (headingMatch) {
						flushText(i);
						const level = headingMatch[1].length;
						const sizes = { 1: 18, 2: 16, 3: 15, 4: 14 };
						nodes.push(h("div", {
							key: `${keyPrefix}-h-${i}`,
							style: {
								fontSize: sizes[level] ?? 14,
								fontWeight: 600,
								margin: "12px 0 6px",
								lineHeight: 1.4
							}
						}, renderInline(headingMatch[2], `${keyPrefix}-hi-${i}`)));
						i += 1;
						continue;
					}

					textBuf.push(line);
					i += 1;
				}
				flushText(lines.length);
				return nodes;
			};

			/** 轻量渲染助手回复（代码块 + 表格 + 标题 + 段落），贴近 DSH 原生消息风格。 */
			const renderAssistantText = (text) => {
				const segments = String(text).split(/(```[\s\S]*?```)/g);
				return segments.map((seg, i) => {
					if (seg.startsWith("```") && seg.endsWith("```")) {
						const inner = seg.slice(3, -3).replace(/^[a-zA-Z0-9_-]+\n/, "");
						return h("pre", {
							key: `code-${i}`,
							style: {
								margin: "8px 0",
								padding: "10px 12px",
								borderRadius: 10,
								background: "var(--dsw-alias-bg-module-platform)",
								border: "1px solid var(--dsw-alias-border-l1)",
								overflowX: "auto",
								fontFamily: "var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)",
								fontSize: 12,
								lineHeight: 1.55
							}
						}, h("code", null, inner));
					}
					if (!seg) return null;
					return h(Fragment, { key: `txt-${i}` }, renderTextBlocks(seg, `blk-${i}`));
				});
			};

			let body;
			if (loading) {
				body = h("div", {
					style: { padding: "32px 20px", textAlign: "center", fontSize: 13, color: "var(--dsw-alias-label-secondary)" }
				}, t("preview.loading"));
			} else if (loadError !== null) {
				body = h("div", {
					role: "alert",
					style: { padding: "24px 20px", fontSize: 13, color: "var(--dsw-alias-state-error-primary)" }
				}, loadError);
			} else if (messages.length === 0) {
				body = h("div", {
					style: { padding: "32px 20px", textAlign: "center", fontSize: 13, color: "var(--dsw-alias-label-secondary)" }
				}, t("preview.empty"));
			} else {
				body = h("div", {
					style: {
						display: "flex",
						flexDirection: "column",
						gap: 18,
						padding: "20px 24px"
					}
				}, messages.map((msg, idx) => {
					const isUser = msg.role === "user";
					if (isUser) {
						return h("div", {
							key: idx,
							style: { display: "flex", justifyContent: "flex-end" }
						},
							h("div", {
								style: {
									maxWidth: "80%",
									padding: "10px 14px",
									borderRadius: 14,
									background: "var(--dsw-alias-bg-module-platform)",
									color: "var(--dsw-alias-label-primary)",
									fontSize: 14,
									lineHeight: 1.65,
									whiteSpace: "pre-wrap",
									wordBreak: "break-word",
									userSelect: "text"
								}
							}, msg.text));
					}
					return h("div", {
						key: idx,
						style: {
							width: "100%",
							color: "var(--dsw-alias-label-primary)",
							fontSize: 14,
							lineHeight: 1.7,
							userSelect: "text"
						}
					}, renderAssistantText(msg.text));
				}));
			}

			return h("div", {
				role: "dialog",
				"aria-modal": true,
				"aria-label": session.title,
				"data-unarchive-preview-modal": true,
				onClick: onClose,
				style: {
					position: "fixed",
					inset: 0,
					zIndex: 80,
					background: "var(--dsw-alias-bg-mask-1, rgba(0, 0, 0, 0.36))",
					display: "flex",
					alignItems: "center",
					justifyContent: "center",
					padding: 20,
					boxSizing: "border-box"
				}
			},
				h("div", {
					onClick: (e) => e.stopPropagation(),
					style: {
						width: "min(760px, 100%)",
						height: "min(80vh, 720px)",
						background: "var(--dsw-alias-bg-layer-2)",
						color: "var(--dsw-alias-label-primary)",
						border: "1px solid var(--dsw-alias-border-l2)",
						borderRadius: 14,
						boxShadow: "0 12px 40px rgba(0, 0, 0, 0.18)",
						display: "flex",
						flexDirection: "column",
						overflow: "hidden"
					}
				},
					// Header
					h("div", {
						style: {
							display: "flex",
							alignItems: "center",
							justifyContent: "space-between",
							gap: 12,
							padding: "14px 18px",
							borderBottom: "1px solid var(--dsw-alias-border-l1)",
							flex: "none"
						}
					},
						h("div", { style: { display: "flex", alignItems: "center", gap: 8, minWidth: 0, flex: 1 } },
							h("span", {
								style: {
									fontSize: 14,
									fontWeight: 600,
									whiteSpace: "nowrap",
									overflow: "hidden",
									textOverflow: "ellipsis"
								},
								title: session.title
							}, session.title),
							h("span", {
								style: {
									flex: "none",
									fontSize: 11,
									padding: "2px 8px",
									borderRadius: 999,
									background: "var(--dsw-alias-bg-module-platform)",
									color: "var(--dsw-alias-label-secondary)",
									border: "1px solid var(--dsw-alias-border-l1)"
								}
							}, t("preview.badge"))
						),
						h("button", {
							type: "button",
							className: "dsh-unarchive-close",
							title: t("close"),
							"aria-label": t("close"),
							onClick: onClose,
							style: {
								flex: "none",
								cursor: "pointer",
								width: 28,
								height: 28,
								borderRadius: 8,
								border: "none",
								background: "transparent",
								color: "var(--dsw-alias-label-secondary)",
								display: "inline-flex",
								alignItems: "center",
								justifyContent: "center"
							}
						}, h(CloseIcon, { size: 14 }))
					),
					// Body
					h("div", {
						ref: scrollRef,
						className: "dsh-unarchive-scroll",
						style: { flex: 1, minHeight: 0, overflowY: "scroll" }
					}, body),
					// Footer
					h("div", {
						style: {
							display: "flex",
							alignItems: "center",
							justifyContent: "space-between",
							gap: 12,
							padding: "12px 18px",
							borderTop: "1px solid var(--dsw-alias-border-l1)",
							background: "var(--dsw-alias-bg-layer-2)",
							flex: "none"
						}
					},
						h("span", {
							style: { fontSize: 12, color: "var(--dsw-alias-label-secondary)" }
						}, t("preview.footer")),
						h("button", {
							type: "button",
							disabled: busy,
							className: "dsh-unarchive-restore",
							onClick: () => onRestore(session.id),
							style: {
								flex: "none",
								cursor: busy ? "default" : "pointer",
								display: "inline-flex",
								alignItems: "center",
								gap: 6,
								padding: "7px 14px",
								borderRadius: 8,
								border: "1px solid var(--dsw-alias-border-l2)",
								background: "var(--dsw-alias-bg-layer-1)",
								color: "var(--dsw-alias-label-primary)",
								fontSize: 12,
								fontWeight: 500,
								whiteSpace: "nowrap"
							}
						},
							h(RestoreIcon, { size: 13 }),
							h("span", null, busy ? t("restoring") : t("preview.restore")))
					)
				)
			);
		}

		/**
		 * 创建侧栏底部「已归档」按钮 + 展开面板组件。
		 */
		function createArchivedPanel(ctx) {
			return function ArchivedPanel({ wide, useSessions, useWorkspaces, t }) {
				const archivedIds = useWorkspaces((state) => state.archivedSessionIds);
				const sessions = useSessions((state) => state);
				const [open, setOpen] = useState(false);
				const [busyId, setBusyId] = useState(null);
				const [error, setError] = useState(null);
				const [query, setQuery] = useState("");
				const [origins, setOrigins] = useState(null);
				const [originFilter, setOriginFilter] = useState("all");
				const [previewSession, setPreviewSession] = useState(null);
				const rootRef = useRef(null);
				const [anchor, setAnchor] = useState(null);

				useEffect(() => {
					if (!open) return;
					let cancelled = false;
					fetch("/api/chatsync/session-origins")
						.then((res) => (res.ok ? res.json() : null))
						.then((data) => {
							if (!cancelled && data && data.ok) setOrigins(data);
						})
						.catch(() => {});
					return () => { cancelled = true; };
				}, [open]);

				const rows = useMemo(() => {
					const set = new Set(archivedIds ?? []);
					const sessionOrigins = origins?.sessions ?? null;
					const out = [];
					for (const id of sessions.ids) {
						const summary = sessions.byId[id];
						if (summary !== void 0 && !summary.blank && summary.origin !== "subagent" && set.has(id)) {
							const info = sessionOrigins?.[id];
							const isLocal = info ? info.isLocal !== false : true;
							const deviceId = isLocal ? "local" : (info?.deviceId || "remote-other");
							const deviceName = isLocal
								? t("origin.local")
								: (info?.deviceName || t("origin.remote"));
							out.push({
								id,
								title: summary.displayTitle ?? summary.title ?? id,
								updatedAt: summary.updatedAt ?? 0,
								isLocal,
								deviceId,
								deviceName
							});
						}
					}
					out.sort((a, b) => b.updatedAt - a.updatedAt);
					return out;
				}, [sessions, archivedIds, origins, t]);

				const originTabs = useMemo(() => {
					const remoteMap = new Map();
					let localCount = 0;
					for (const row of rows) {
						if (row.isLocal) {
							localCount += 1;
						} else {
							const prev = remoteMap.get(row.deviceId);
							if (prev) prev.count += 1;
							else remoteMap.set(row.deviceId, { key: `device:${row.deviceId}`, label: row.deviceName, count: 1 });
						}
					}
					if (remoteMap.size === 0) return [];
					const remotes = [...remoteMap.values()].sort((a, b) => a.label.localeCompare(b.label, "zh-Hans-CN"));
					return [
						{ key: "all", label: t("origin.all"), count: rows.length },
						{ key: "local", label: t("origin.local"), count: localCount },
						...remotes
					];
				}, [rows, t]);

				useEffect(() => {
					if (originFilter !== "all" && !originTabs.some((tab) => tab.key === originFilter)) {
						setOriginFilter("all");
					}
				}, [originFilter, originTabs]);

				// 全部恢复（或面板打开期间列表被外部清空）时自动收起。
				useEffect(() => {
					if (open && rows.length === 0 && (archivedIds ?? []).length === 0) setOpen(false);
				}, [open, rows, archivedIds]);

				// 打开时计算锚点：面板左缘贴按钮左缘（侧栏在左侧，向右展开），
				// 底缘在按钮上方 8px。按钮在屏幕左侧，left 锚定保证面板整体在视口内。
				useEffect(() => {
					if (!open) return;
					const el = rootRef.current;
					if (el === null) return;
					const rect = el.getBoundingClientRect();
					setAnchor({ left: Math.max(8, rect.left), bottom: window.innerHeight - rect.top + 8 });
				}, [open]);

				const restoreAndOpen = async (sessionId) => {
					if (busyId !== null) return;
					setBusyId(sessionId);
					setError(null);
					try {
						await postRestore(sessionId);
						await waitForUnarchived(ctx, sessionId);
						setPreviewSession(null);
						setOpen(false);
						const nav = ctx.get("uiWorkspace");
						if (nav && typeof nav.openSession === "function") {
							nav.openSession(sessionId);
						}
					} catch (cause) {
						setError(`${t("restore.error")}: ${cause instanceof Error ? cause.message : String(cause)}`);
					} finally {
						setBusyId(null);
					}
				};

				const openPreview = (row) => {
					setOpen(false);
					setPreviewSession(row);
				};

				const trimmed = query.trim().toLowerCase();
				const byOrigin = originFilter === "all"
					? rows
					: originFilter === "local"
						? rows.filter((row) => row.isLocal)
						: rows.filter((row) => !row.isLocal && `device:${row.deviceId}` === originFilter);
				const visible = trimmed === "" ? byOrigin : byOrigin.filter((row) => row.title.toLowerCase().includes(trimmed));
				const showOriginBadge = originTabs.length > 0 && originFilter === "all";

				const buttonStyle = {
					cursor: "pointer",
					height: wide ? 42 : 36,
					width: wide ? "100%" : 36,
					color: "var(--dsw-alias-label-secondary)",
					background: "transparent",
					border: "none",
					borderRadius: wide ? 12 : "50%",
					padding: wide ? "0 10px 0 8px" : "0",
					display: "inline-flex",
					alignItems: "center",
					justifyContent: wide ? "flex-start" : "center",
					gap: 6,
					fontSize: 12,
					lineHeight: "18px",
					flex: "none",
					whiteSpace: "nowrap",
					boxSizing: "border-box"
				};

				const panelStyle = {
					position: "fixed",
					zIndex: 60,
					width: 340,
					maxWidth: "calc(100vw - 16px)",
					left: anchor?.left ?? 12,
					bottom: anchor?.bottom ?? 48,
					background: "var(--dsw-alias-bg-layer-2)",
					color: "var(--dsw-alias-label-primary)",
					border: "1px solid var(--dsw-alias-border-l2)",
					borderRadius: 12,
					boxShadow: "0 8px 24px rgba(0, 0, 0, 0.12)",
					overflow: "hidden",
					display: "flex",
					flexDirection: "column"
				};

				// —— 组装面板内容（中间变量，避免深度嵌套）——
				let panelBody;
				if (rows.length === 0) {
					panelBody = h("div", {
						style: { padding: "14px 12px", fontSize: 12, color: "var(--dsw-alias-label-secondary)" }
					}, t("panel.empty"));
				} else {
					const listItems = visible.map((row) => h("div", {
						key: row.id,
						className: "dsh-unarchive-row",
						role: "button",
						tabIndex: 0,
						title: `${row.title} — ${t("preview.hint")}`,
						onClick: () => openPreview(row),
						onKeyDown: (e) => {
							if (e.key === "Enter" || e.key === " ") {
								e.preventDefault();
								openPreview(row);
							}
						},
						style: {
							display: "flex", alignItems: "center", gap: 6,
							padding: "6px 8px", borderRadius: 8,
							fontSize: 12,
							cursor: "pointer",
							transition: "background 120ms ease"
						}
					},
						h("span", {
							style: {
								flex: 1, minWidth: 0,
								whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
								color: "var(--dsw-alias-label-primary)"
							}
						}, row.title),
						showOriginBadge && h("span", {
							style: {
								flex: "none",
								maxWidth: 92,
								whiteSpace: "nowrap",
								overflow: "hidden",
								textOverflow: "ellipsis",
								padding: "1px 6px",
								borderRadius: 999,
								background: "var(--dsw-alias-interactive-bg-hover)",
								color: "var(--dsw-alias-label-secondary)",
								fontSize: 10,
								lineHeight: "15px"
							},
							title: row.deviceName
						}, row.deviceName),
						h("button", {
							type: "button",
							disabled: busyId !== null,
							className: "dsh-unarchive-restore",
							"data-unarchive-restore": row.id,
							style: {
								cursor: busyId === null ? "pointer" : "default",
								flex: "none",
								display: "inline-flex", alignItems: "center", gap: 4,
								padding: "3px 8px",
								borderRadius: 6,
								border: "1px solid var(--dsw-alias-border-l2)",
								background: "transparent",
								color: "var(--dsw-alias-label-secondary)",
								fontSize: 11,
								transition: "background 120ms ease, color 120ms ease, border-color 120ms ease"
							},
							onClick: (e) => {
								e.stopPropagation();
								restoreAndOpen(row.id);
							}
						},
							h(RestoreIcon, { size: 12 }),
							h("span", null, busyId === row.id ? t("restoring") : t("restore")))));
					const empty = visible.length === 0
						? h("div", { style: { padding: "10px 8px", fontSize: 12, color: "var(--dsw-alias-label-secondary)" } },
							t("panel.empty"))
						: null;
					panelBody = h("div", {
						style: {
							maxHeight: "min(45vh, 380px)",
							overflowY: "auto",
							padding: "0 6px 8px",
							display: "flex",
							flexDirection: "column",
							gap: 2
						}
					}, empty, listItems);
				}

				const searchBox = rows.length > 0
					? h("input", {
						type: "text",
						value: query,
						placeholder: t("search.placeholder"),
						"aria-label": t("search.placeholder"),
						style: {
							margin: "0 10px 8px",
							padding: "6px 10px",
							borderRadius: 8,
							border: "1px solid var(--dsw-alias-border-l1)",
							background: "var(--dsw-alias-bg-module-platform)",
							color: "var(--dsw-alias-label-primary)",
							fontSize: 12,
							outline: "none"
						},
						onChange: (e) => setQuery(e.target.value),
						onKeyDown: (e) => { if (e.key === "Escape") setQuery(""); }
					})
					: null;

				const header = h("div", {
					style: {
						display: "flex", alignItems: "center", justifyContent: "space-between",
						padding: "10px 12px", fontSize: 13, fontWeight: 600
					}
				},
					h("span", null, t("panel.title")),
					h("span", {
						style: { color: "var(--dsw-alias-label-secondary)", fontSize: 12, fontWeight: 400 }
					}, rows.length === 0 ? "" : `${rows.length}`));

				const originFilterBar = originTabs.length > 0
					? h("div", {
						role: "tablist",
						"aria-label": t("panel.title"),
						style: {
							display: "flex",
							flexWrap: "wrap",
							gap: 4,
							padding: "0 10px 8px"
						}
					}, originTabs.map((tab) => h("button", {
						key: tab.key,
						type: "button",
						role: "tab",
						"aria-selected": originFilter === tab.key,
						"data-active": originFilter === tab.key ? "true" : "false",
						className: "dsh-unarchive-tab",
						onClick: () => setOriginFilter(tab.key)
					}, `${tab.label} · ${tab.count}`)))
					: null;

				const panel = open ? h("div", {
					style: panelStyle,
					"data-unarchive-panel": true,
					role: "dialog",
					"aria-label": t("panel.title")
				}, header, searchBox, originFilterBar, panelBody,
					error !== null && h("div", {
						role: "alert",
						style: { padding: "8px 12px", fontSize: 12, color: "var(--dsw-alias-state-error-primary)" }
					}, error)) : null;

				return h(Fragment, null,
					open && h("div", {
						style: { position: "fixed", inset: 0, zIndex: 59, background: "transparent" },
						onClick: () => setOpen(false)
					}),
					h("button", {
						ref: rootRef,
						type: "button",
						style: buttonStyle,
						className: "dsh-unarchive-trigger",
						title: t("footer.action"),
						"aria-label": t("footer.action"),
						"aria-expanded": open,
						"data-unarchive-trigger": true,
						onClick: () => setOpen((v) => !v)
					}, h(ArchiveIcon, { size: wide ? 14 : 16 }),
						wide && h("span", null, `${t("footer.action")}${rows.length > 0 ? ` · ${rows.length}` : ""}`)),
					panel,
					previewSession !== null && h(PreviewModal, {
						session: previewSession,
						busy: busyId === previewSession.id,
						onClose: () => setPreviewSession(null),
						onRestore: restoreAndOpen,
						t
					})
				);
			};
		}

		/** cordis service 依赖：slots（附加位注册）+ locale（i18n 字典）。 */
		const inject = ["slots", "locale"];

		/**
		 * 注册入口：i18n + sidebar.footer.action 附加位。
		 * @param ctx - client root context。
		 */
		function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NS, { zh, en }), "session-unarchive: dictionaries");

			const ArchivedPanel = createArchivedPanel(ctx);

			ctx.slots.inject("sidebar.footer.action", () => ctx.slots.register({
				name: "sidebar.footer.action",
				id: "session-unarchive",
				locale: NS
			}, ArchivedPanel));
		}

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
