window.__ModuleLoader__.load({ id: "@liyuera/dsh-favorite-prompts", factory: (require) => {
var module = { exports: {} }; var exports = module.exports;
//#region rolldown:runtime
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
	if (from && typeof from === "object" || typeof from === "function") for (var keys = __getOwnPropNames(from), i = 0, n = keys.length, key; i < n; i++) {
		key = keys[i];
		if (!__hasOwnProp.call(to, key) && key !== except) __defProp(to, key, {
			get: ((k) => from[k]).bind(null, key),
			enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable
		});
	}
	return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", {
	value: mod,
	enumerable: true
}) : target, mod));

//#endregion
let react_jsx_runtime = require("react/jsx-runtime");
react_jsx_runtime = __toESM(react_jsx_runtime);
let react = require("react");
react = __toESM(react);
let __deepseek_ai_dsh_client_ui_primitives_client = require("@deepseek-ai/dsh-client-ui-primitives/client");
__deepseek_ai_dsh_client_ui_primitives_client = __toESM(__deepseek_ai_dsh_client_ui_primitives_client);
let __deepseek_ai_dsh_client_store = require("@deepseek-ai/dsh-client-store");
__deepseek_ai_dsh_client_store = __toESM(__deepseek_ai_dsh_client_store);

//#region \0dsh-css:/Users/liyu/Documents/www/DeepSeek/deepseek-harness/deepseek-harness-plugin/.agents/worktrees/chrome-browser-sandbox/ui-favorite-prompts/src/client/settings/FavoritesSettingsPage.module.css.mjs
const css$1 = ".in9xbG_page{flex-direction:column;gap:12px;display:flex}.in9xbG_toolbar{justify-content:flex-end;display:flex}.in9xbG_notice{font-size:var(--dsh-content-font-size-secondary,13px);line-height:calc(20px + var(--dsh-content-font-delta,0px));color:var(--dsw-alias-label-tertiary)}.in9xbG_empty{font-size:var(--dsh-content-font-size-secondary,13px);line-height:calc(22px + var(--dsh-content-font-delta,0px));color:var(--dsw-alias-label-tertiary);padding:24px 0}.in9xbG_list{flex-direction:column;gap:8px;margin:0;padding:0;list-style:none;display:flex}.in9xbG_row{border:.5px solid var(--dsw-alias-border-l3);border-radius:10px;align-items:flex-start;gap:12px;padding:10px 12px;display:flex}.in9xbG_rowBody{flex-direction:column;flex:1;gap:4px;min-width:0;display:flex}.in9xbG_text{white-space:pre-wrap;word-break:break-word;font-size:var(--dsh-content-font-size-secondary,13px);line-height:calc(20px + var(--dsh-content-font-delta,0px));color:var(--dsw-alias-label-primary)}.in9xbG_meta{font-size:var(--dsh-content-font-size-secondary,13px);color:var(--dsw-alias-label-tertiary)}.in9xbG_rowActions{align-items:center;gap:4px;display:flex}.in9xbG_editor{box-sizing:border-box;resize:vertical;border:.5px solid var(--dsw-alias-border-l3);width:100%;min-height:96px;color:var(--dsw-alias-label-primary);font-family:inherit;font-size:var(--dsh-content-font-size-secondary,13px);line-height:calc(20px + var(--dsh-content-font-delta,0px));background:0 0;border-radius:8px;padding:8px 10px}.in9xbG_editor:focus-visible{outline:2px solid var(--dsw-alias-border-l3);outline-offset:1px}.in9xbG_nameInput{box-sizing:border-box;border:.5px solid var(--dsw-alias-border-l3);width:100%;color:var(--dsw-alias-label-primary);font-family:inherit;font-size:var(--dsh-content-font-size-secondary,13px);line-height:calc(20px + var(--dsh-content-font-delta,0px));background:0 0;border-radius:8px;padding:6px 10px}.in9xbG_nameInput:focus-visible{outline:2px solid var(--dsw-alias-border-l3);outline-offset:1px}";
const tagId$1 = "@liyuera/dsh-favorite-prompts/FavoritesSettingsPage.module.css";
if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId$1) + "]") === null) {
	const tag = document.createElement("style");
	tag.dataset.plugin = "@liyuera/dsh-favorite-prompts";
	tag.dataset.pluginCss = tagId$1;
	tag.textContent = css$1;
	document.head.appendChild(tag);
}
var FavoritesSettingsPage_module_css_default = {
	"editor": "in9xbG_editor",
	"empty": "in9xbG_empty",
	"list": "in9xbG_list",
	"meta": "in9xbG_meta",
	"nameInput": "in9xbG_nameInput",
	"notice": "in9xbG_notice",
	"page": "in9xbG_page",
	"row": "in9xbG_row",
	"rowActions": "in9xbG_rowActions",
	"rowBody": "in9xbG_rowBody",
	"text": "in9xbG_text",
	"toolbar": "in9xbG_toolbar"
};

//#endregion
//#region lib/types/client/settings/FavoritesSettingsPage.js
/** No row is open. */
const IDLE = {
	editingId: null,
	draft: "",
	confirmingId: null,
	adding: false,
	draftName: ""
};
/**
* Render the management page: edit, delete, and add saved prompts.
* @param props - favorites hook and actions, plus the locale seat.
* @returns the page body.
*/
function FavoritesSettingsPage({ useFavorites, actions, t }) {
	const status = useFavorites((state) => state.status);
	const error = useFavorites((state) => state.error);
	const items = useFavorites((state) => state.items);
	const [row, setRow] = (0, react.useState)(IDLE);
	const [renameError, setRenameError] = (0, react.useState)(null);
	const submitEdit = async () => {
		if (row.editingId === null || row.draft.trim() === "") return;
		const current = items.find((item) => item.id === row.editingId);
		const name = row.draftName.trim();
		setRenameError(null);
		if (name !== "" && name !== current?.name) {
			const renamed = await actions.rename(row.editingId, name);
			if (!renamed.ok) {
				setRenameError(renamed.error);
				return;
			}
		}
		await actions.update(row.editingId, row.draft);
		setRow(IDLE);
	};
	const submitAdd = async () => {
		if (row.draft.trim() === "") return;
		await actions.add(row.draft);
		setRow(IDLE);
	};
	const onDelete = async (id) => {
		if (row.confirmingId !== id) {
			setRow({
				...IDLE,
				confirmingId: id
			});
			return;
		}
		await actions.remove(id);
		setRow(IDLE);
	};
	if (status === "loading") return (0, react_jsx_runtime.jsx)("div", {
		className: FavoritesSettingsPage_module_css_default.notice,
		children: t("settings.loading")
	});
	if (status === "error") return (0, react_jsx_runtime.jsx)("div", {
		className: FavoritesSettingsPage_module_css_default.notice,
		children: t("settings.unavailable", { reason: error ?? "" })
	});
	const busy = row.editingId !== null || row.adding;
	return (0, react_jsx_runtime.jsxs)("div", {
		className: FavoritesSettingsPage_module_css_default.page,
		children: [
			renameError !== null && (0, react_jsx_runtime.jsx)("div", {
				className: FavoritesSettingsPage_module_css_default.notice,
				role: "alert",
				children: t("settings.renameFailed", { reason: renameError })
			}),
			(0, react_jsx_runtime.jsx)("div", {
				className: FavoritesSettingsPage_module_css_default.toolbar,
				children: (0, react_jsx_runtime.jsx)(__deepseek_ai_dsh_client_ui_primitives_client.Button, {
					variant: "outline",
					size: "sm",
					disabled: busy,
					onClick: () => {
						setRow({
							...IDLE,
							adding: true
						});
					},
					children: t("settings.new")
				})
			}),
			row.adding && (0, react_jsx_runtime.jsxs)("div", {
				className: FavoritesSettingsPage_module_css_default.rowBody,
				children: [(0, react_jsx_runtime.jsx)("textarea", {
					className: FavoritesSettingsPage_module_css_default.editor,
					"aria-label": t("settings.text"),
					value: row.draft,
					placeholder: t("settings.placeholder"),
					onChange: (event) => {
						setRow((current) => ({
							...current,
							draft: event.target.value
						}));
					}
				}), (0, react_jsx_runtime.jsxs)("div", {
					className: FavoritesSettingsPage_module_css_default.rowActions,
					children: [(0, react_jsx_runtime.jsx)(__deepseek_ai_dsh_client_ui_primitives_client.Button, {
						variant: "primary",
						size: "sm",
						onClick: () => {
							submitAdd();
						},
						children: t("settings.save")
					}), (0, react_jsx_runtime.jsx)(__deepseek_ai_dsh_client_ui_primitives_client.Button, {
						variant: "ghost",
						size: "sm",
						onClick: () => {
							setRow(IDLE);
						},
						children: t("settings.cancel")
					})]
				})]
			}),
			items.length === 0 && !row.adding ? (0, react_jsx_runtime.jsx)("div", {
				className: FavoritesSettingsPage_module_css_default.empty,
				children: t("settings.empty")
			}) : (0, react_jsx_runtime.jsx)("ul", {
				className: FavoritesSettingsPage_module_css_default.list,
				children: items.map((item) => (0, react_jsx_runtime.jsxs)("li", {
					className: FavoritesSettingsPage_module_css_default.row,
					children: [(0, react_jsx_runtime.jsx)("div", {
						className: FavoritesSettingsPage_module_css_default.rowBody,
						children: row.editingId === item.id ? (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [(0, react_jsx_runtime.jsx)("input", {
							className: FavoritesSettingsPage_module_css_default.nameInput,
							"aria-label": t("settings.name"),
							placeholder: t("settings.namePlaceholder"),
							value: row.draftName,
							onChange: (event) => {
								setRow((current) => ({
									...current,
									draftName: event.target.value
								}));
							}
						}), (0, react_jsx_runtime.jsx)("textarea", {
							className: FavoritesSettingsPage_module_css_default.editor,
							"aria-label": t("settings.text"),
							value: row.draft,
							onChange: (event) => {
								setRow((current) => ({
									...current,
									draft: event.target.value
								}));
							}
						})] }) : (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [(0, react_jsx_runtime.jsx)("span", {
							className: FavoritesSettingsPage_module_css_default.text,
							children: item.text
						}), (0, react_jsx_runtime.jsxs)("span", {
							className: FavoritesSettingsPage_module_css_default.meta,
							children: [item.name === void 0 ? "" : `@${item.name} · `, t("settings.createdAt", { time: new Date(item.createdAt).toLocaleString() })]
						})] })
					}), (0, react_jsx_runtime.jsx)("div", {
						className: FavoritesSettingsPage_module_css_default.rowActions,
						children: row.editingId === item.id ? (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [(0, react_jsx_runtime.jsx)(__deepseek_ai_dsh_client_ui_primitives_client.Button, {
							variant: "primary",
							size: "sm",
							onClick: () => {
								submitEdit();
							},
							children: t("settings.save")
						}), (0, react_jsx_runtime.jsx)(__deepseek_ai_dsh_client_ui_primitives_client.Button, {
							variant: "ghost",
							size: "sm",
							onClick: () => {
								setRow(IDLE);
							},
							children: t("settings.cancel")
						})] }) : (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [(0, react_jsx_runtime.jsx)(__deepseek_ai_dsh_client_ui_primitives_client.Button, {
							variant: "ghost",
							size: "sm",
							disabled: busy,
							onClick: () => {
								setRenameError(null);
								setRow({
									...IDLE,
									editingId: item.id,
									draft: item.text,
									draftName: item.name ?? ""
								});
							},
							children: t("settings.edit")
						}), (0, react_jsx_runtime.jsx)(__deepseek_ai_dsh_client_ui_primitives_client.Button, {
							variant: row.confirmingId === item.id ? "primary" : "ghost",
							size: "sm",
							disabled: busy,
							onClick: () => {
								onDelete(item.id);
							},
							children: row.confirmingId === item.id ? t("settings.confirmDelete") : t("settings.delete")
						})] })
					})]
				}, item.id))
			})
		]
	});
}

//#endregion
//#region lib/types/mentions.js
/**
* The mention grammar, in one place.
*
* A user message cites saved prompts as bare `@name` tokens. Three readers share
* this module so they can never drift apart: the bubble decorator's shape rule
* (harness side, mirrored by construction), the host that expands citations into
* context, and the transcript's citation line. What looks like a chip is what
* expands, and what expands is what the line lists.
*/
/** Most references expanded from one message, and listed by the citation line. */
const MAX_REFERENCES_PER_MESSAGE = 3;
/** Sentence punctuation a bare mention may carry without being part of the name. */
const TRAILING_PUNCTUATION_RE = /[.,;:!?，。；：！？]+$/u;
/** The boundary rule the bubble decorator uses: `@token` at start or after whitespace. */
const MENTION_RE = /(^|\s)@([^\s]+)/gu;
/**
* Collect the mention names one message text cites.
* @param text - plain text of one user message.
* @returns distinct names in order of first appearance.
*/
function scanMentions(text) {
	const names = [];
	MENTION_RE.lastIndex = 0;
	let match;
	while ((match = MENTION_RE.exec(text)) !== null) {
		const raw = match[2];
		if (raw.startsWith("\"")) continue;
		const name = raw.replace(TRAILING_PUNCTUATION_RE, "");
		if (name === "" || name.includes("/") || names.includes(name)) continue;
		names.push(name);
	}
	return names;
}
/**
* Resolve mention names through a caller-supplied lookup.
* @param names - names from {@link scanMentions}.
* @param lookup - finds the cited prompt for a name, or `undefined` when none.
* @returns hits, misses, and how many mentions the cap dropped.
*/
function resolveMentions(names, lookup) {
	const capped = names.slice(0, MAX_REFERENCES_PER_MESSAGE);
	const resolved = [];
	const unresolved = [];
	for (const name of capped) {
		const found = lookup(name);
		if (found === void 0) unresolved.push(name);
		else resolved.push(found);
	}
	return {
		names: [...capped],
		resolved,
		unresolved,
		omitted: names.length - capped.length
	};
}

//#endregion
//#region lib/types/client/normalize.js
/**
* Prompt identity: the whitespace and encoding differences two copies of the
* same prompt may carry. This is the single definition of "the same prompt";
* the derived lookup index in the store is built from it, and nothing about it
* is persisted (a stored hash would freeze the rule).
*/
/** Longest derived menu identity, in code points. */
const CANDIDATE_NAME_LIMIT = 40;
/**
* Fold the differences that do not change which prompt a text is: encoding
* form, line endings, and every run of horizontal whitespace (each line's runs
* become one space, and each line's ends are trimmed). Line structure is kept —
* blank lines stay blank.
* @param text - raw prompt or message text.
* @returns the comparison form.
*/
function normalizeText(text) {
	return text.normalize("NFC").replace(/\r\n?/gu, "\n").split("\n").map((line) => line.replace(/[ \t]+/gu, " ").trim()).join("\n").trim();
}
/**
* Derive the short menu identity of one saved prompt.
* @param text - saved prompt text.
* @param taken - identities already used in the same menu.
* @returns a unique identity within `taken`.
*/
function candidateName(text, taken) {
	const trimmed = (text.split("\n").find((line) => line.trim() !== "") ?? text).trim();
	const base = [...trimmed].slice(0, CANDIDATE_NAME_LIMIT).join("") || trimmed;
	if (!taken.has(base)) return base;
	for (let n = 2;; n += 1) {
		const candidate = `${base} (${n})`;
		if (!taken.has(candidate)) return candidate;
	}
}
/**
* One-line preview for a menu row or a settings row.
* @param text - saved prompt text.
* @param limit - longest preview in code points.
* @returns the flattened preview.
*/
function previewText(text, limit = 80) {
	const flat = normalizeText(text).replace(/\n+/gu, " ");
	const points = [...flat];
	return points.length <= limit ? flat : `${points.slice(0, limit).join("")}…`;
}

//#endregion
//#region lib/types/client/strip/icons.js
/** Hollow bookmark: this message is not saved. */
const IconBookmarkOutline16 = ({ size = 16, className }) => (0, react_jsx_runtime.jsx)("svg", {
	width: size,
	height: size,
	className,
	viewBox: "0 0 16 16",
	fill: "none",
	xmlns: "http://www.w3.org/2000/svg",
	children: (0, react_jsx_runtime.jsx)("path", {
		d: "M4 1.75h8c.69 0 1.25.56 1.25 1.25v11.2c0 .52-.6.8-1 .48L8 11.4l-4.25 3.28c-.4.31-1 .04-1-.48V3c0-.69.56-1.25 1.25-1.25Z",
		stroke: "currentColor",
		strokeWidth: "1.3",
		strokeLinejoin: "round"
	})
});
/** Solid bookmark: this message is saved. */
const IconBookmarkFill16 = ({ size = 16, className }) => (0, react_jsx_runtime.jsx)("svg", {
	width: size,
	height: size,
	className,
	viewBox: "0 0 16 16",
	fill: "none",
	xmlns: "http://www.w3.org/2000/svg",
	children: (0, react_jsx_runtime.jsx)("path", {
		d: "M4 1.75h8c.69 0 1.25.56 1.25 1.25v11.2c0 .52-.6.8-1 .48L8 11.4l-4.25 3.28c-.4.31-1 .04-1-.48V3c0-.69.56-1.25 1.25-1.25Z",
		fill: "currentColor"
	})
});

//#endregion
//#region \0dsh-css:/Users/liyu/Documents/www/DeepSeek/deepseek-harness/deepseek-harness-plugin/.agents/worktrees/chrome-browser-sandbox/ui-favorite-prompts/src/client/strip/FavoriteStrip.module.css.mjs
const css = ".pPgMka_strip{height:calc(28px + var(--dsh-content-font-delta,0px));justify-content:flex-end;align-items:center;gap:8px;margin-top:-4px;display:flex}.pPgMka_action{width:calc(28px + var(--dsh-content-font-delta,0px));height:calc(28px + var(--dsh-content-font-delta,0px));color:var(--dsw-alias-label-tertiary);cursor:pointer;background:0 0;border:none;border-radius:28px;justify-content:center;align-items:center;padding:6px;display:inline-flex}.pPgMka_action svg{width:calc(15px + var(--dsh-content-font-delta,0px));height:calc(15px + var(--dsh-content-font-delta,0px))}.pPgMka_action:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}.pPgMka_action[data-saved]{color:var(--dsw-alias-label-secondary)}.pPgMka_undo{font-size:var(--dsh-content-font-size-secondary,13px);line-height:calc(20px + var(--dsh-content-font-delta,0px));color:var(--dsw-alias-label-tertiary);align-items:center;gap:6px;display:inline-flex}.pPgMka_undoButton{font:inherit;color:var(--dsw-alias-link);cursor:pointer;background:0 0;border:none;padding:0}.pPgMka_undoButton:hover{text-underline-offset:3px;text-decoration:underline dotted}@media (hover:hover){.pPgMka_strip{opacity:.35;transition:opacity 80ms}.pPgMka_strip:hover,.pPgMka_strip:focus-within,[data-chat-flow-kind=user]:hover+[data-chat-flow-kind=favorite-strip] .pPgMka_strip{opacity:1}}@media (prefers-reduced-motion:reduce){.pPgMka_strip{transition:none}}.pPgMka_block{flex-direction:column;align-items:flex-end;display:flex}.pPgMka_citations{flex-direction:column;align-items:flex-end;gap:4px;max-width:100%;display:flex}.pPgMka_citationsToggle{max-width:100%;font-family:inherit;font-size:var(--dsh-content-font-size-secondary,13px);line-height:calc(20px + var(--dsh-content-font-delta,0px));color:var(--dsw-alias-label-tertiary);cursor:pointer;background:0 0;border:none;border-radius:6px;flex-wrap:wrap;align-items:baseline;gap:2px;padding:2px 6px;display:inline-flex}.pPgMka_citationsToggle:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}.pPgMka_citationsToggle:focus-visible{outline:2px solid var(--dsw-alias-link);outline-offset:1px}.pPgMka_citationName{color:var(--dsw-alias-label-secondary)}.pPgMka_citationNote{color:var(--dsw-alias-label-tertiary)}.pPgMka_citationsBody{border:.5px solid var(--dsw-alias-border-l3);border-radius:10px;flex-direction:column;gap:8px;max-width:520px;max-height:240px;padding:8px 10px;display:flex;overflow:auto}.pPgMka_citation{flex-direction:column;gap:2px;display:flex}.pPgMka_citationText{font-size:var(--dsh-content-font-size-secondary,13px);line-height:calc(20px + var(--dsh-content-font-delta,0px));color:var(--dsw-alias-label-primary);white-space:pre-wrap;overflow-wrap:anywhere}";
const tagId = "@liyuera/dsh-favorite-prompts/FavoriteStrip.module.css";
if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId) + "]") === null) {
	const tag = document.createElement("style");
	tag.dataset.plugin = "@liyuera/dsh-favorite-prompts";
	tag.dataset.pluginCss = tagId;
	tag.textContent = css;
	document.head.appendChild(tag);
}
var FavoriteStrip_module_css_default = {
	"action": "pPgMka_action",
	"block": "pPgMka_block",
	"citation": "pPgMka_citation",
	"citationName": "pPgMka_citationName",
	"citationNote": "pPgMka_citationNote",
	"citationText": "pPgMka_citationText",
	"citations": "pPgMka_citations",
	"citationsBody": "pPgMka_citationsBody",
	"citationsToggle": "pPgMka_citationsToggle",
	"strip": "pPgMka_strip",
	"undo": "pPgMka_undo",
	"undoButton": "pPgMka_undoButton"
};

//#endregion
//#region lib/types/client/strip/FavoriteStrip.js
/** How long the inline undo stays available, in ms. */
const UNDO_WINDOW_MS = 5e3;
/**
* Render the bookmark strip for one message.
* @param props - node payload, session id, favorites hook and actions, copy.
* @returns the strip row.
*/
function FavoriteStrip({ node, sessionId, useFavorites, actions, t }) {
	const key = normalizeText(node.data.text);
	const saved = useFavorites((state) => state.byText.get(key));
	const items = useFavorites((state) => state.items);
	const ready = useFavorites((state) => state.status === "ready");
	const [removed, setRemoved] = (0, react.useState)(null);
	const [message, setMessage] = (0, react.useState)(null);
	const [open, setOpen] = (0, react.useState)(false);
	const timer = (0, react.useRef)(null);
	const cited = (0, react.useMemo)(() => {
		if (!ready) return null;
		const names = scanMentions(node.data.text);
		if (names.length === 0) return null;
		const byName = /* @__PURE__ */ new Map();
		for (const item of items) if (item.name !== void 0) byName.set(item.name, {
			name: item.name,
			text: item.text
		});
		return resolveMentions(names, (name) => byName.get(name));
	}, [
		ready,
		items,
		node.data.text
	]);
	(0, react.useEffect)(() => () => {
		if (timer.current !== null) clearTimeout(timer.current);
	}, []);
	const announce = (text) => {
		setMessage(text);
		if (timer.current !== null) clearTimeout(timer.current);
		timer.current = setTimeout(() => {
			setMessage(null);
			setRemoved(null);
		}, UNDO_WINDOW_MS);
	};
	const onToggle = async () => {
		if (saved === void 0) {
			announce(await actions.add(node.data.text, {
				sessionId,
				seq: node.data.seq
			}) ? t("strip.added") : t("strip.failed"));
			return;
		}
		const record = await actions.remove(saved.id);
		if (record === null) return;
		setRemoved(record);
		announce(t("strip.undone"));
	};
	const onUndo = async () => {
		if (removed === null) return;
		await actions.restore(removed);
		setRemoved(null);
		setMessage(null);
	};
	const citedNames = cited === null ? [] : [...cited.resolved.map((item) => item.name), ...cited.unresolved];
	const unresolved = new Set(cited?.unresolved ?? []);
	return (0, react_jsx_runtime.jsxs)("div", {
		className: FavoriteStrip_module_css_default.block,
		children: [(0, react_jsx_runtime.jsxs)("div", {
			className: FavoriteStrip_module_css_default.strip,
			children: [message !== null && (0, react_jsx_runtime.jsxs)("span", {
				className: FavoriteStrip_module_css_default.undo,
				role: "status",
				children: [message, removed !== null && (0, react_jsx_runtime.jsx)("button", {
					type: "button",
					className: FavoriteStrip_module_css_default.undoButton,
					onClick: () => {
						onUndo();
					},
					children: t("strip.undo")
				})]
			}), (0, react_jsx_runtime.jsx)("button", {
				type: "button",
				className: FavoriteStrip_module_css_default.action,
				"data-saved": saved === void 0 ? void 0 : true,
				"aria-label": saved === void 0 ? t("strip.favorite") : t("strip.unfavorite"),
				"aria-pressed": saved !== void 0,
				onClick: () => {
					onToggle();
				},
				children: saved === void 0 ? (0, react_jsx_runtime.jsx)(IconBookmarkOutline16, {}) : (0, react_jsx_runtime.jsx)(IconBookmarkFill16, {})
			})]
		}), cited !== null && citedNames.length > 0 && (0, react_jsx_runtime.jsxs)("div", {
			className: FavoriteStrip_module_css_default.citations,
			children: [(0, react_jsx_runtime.jsxs)("button", {
				type: "button",
				className: FavoriteStrip_module_css_default.citationsToggle,
				"aria-expanded": open,
				"aria-label": open ? t("strip.collapse") : t("strip.expand"),
				onClick: () => {
					setOpen((value) => !value);
				},
				children: [
					t("strip.cites"),
					citedNames.map((name, index) => (0, react_jsx_runtime.jsxs)("span", {
						className: FavoriteStrip_module_css_default.citationName,
						children: [
							index === 0 ? " " : t("strip.citesSeparator"),
							`@${name}`,
							unresolved.has(name) && (0, react_jsx_runtime.jsx)("span", {
								className: FavoriteStrip_module_css_default.citationNote,
								children: t("strip.notFound")
							})
						]
					}, name)),
					cited.omitted > 0 && (0, react_jsx_runtime.jsx)("span", {
						className: FavoriteStrip_module_css_default.citationNote,
						children: ` (${t("strip.omitted", { count: String(cited.omitted) })})`
					})
				]
			}), open && (0, react_jsx_runtime.jsxs)("div", {
				className: FavoriteStrip_module_css_default.citationsBody,
				children: [cited.resolved.map((item) => (0, react_jsx_runtime.jsxs)("div", {
					className: FavoriteStrip_module_css_default.citation,
					children: [(0, react_jsx_runtime.jsx)("span", {
						className: FavoriteStrip_module_css_default.citationName,
						children: `@${item.name}`
					}), (0, react_jsx_runtime.jsx)("div", {
						className: FavoriteStrip_module_css_default.citationText,
						children: item.text
					})]
				}, item.name)), cited.unresolved.map((name) => (0, react_jsx_runtime.jsxs)("div", {
					className: FavoriteStrip_module_css_default.citation,
					children: [(0, react_jsx_runtime.jsx)("span", {
						className: FavoriteStrip_module_css_default.citationName,
						children: `@${name}`
					}), (0, react_jsx_runtime.jsx)("div", {
						className: FavoriteStrip_module_css_default.citationNote,
						children: t("strip.notFound")
					})]
				}, name))]
			})]
		})]
	});
}

//#endregion
//#region node_modules/@deepseek-ai/dsh-util-values/lib/index.js
/**
* Lazily scanned view of one JSON object's top-level fields, built from text
* that may still be streaming or from an already parsed object. Nothing is
* scanned until a reader asks; the view remembers every question it answered
* and reports changed answers when the owner refreshes for publication.
* Used for model tool-call arguments: a row reads the fields it
* cares about at whatever granularity it displays, at every stage of the call.
* @module @deepseek-ai/dsh-util-values/src/partial-json
*/
const SIMPLE_ESCAPES = {
	"\"": "\"",
	"\\": "\\",
	"/": "/",
	b: "\b",
	f: "\f",
	n: "\n",
	r: "\r",
	t: "	"
};
const CONTENT_ESCAPE = /[\\\u0000-\u001f]/u;
function isWhitespace(c) {
	return c === " " || c === "\n" || c === "\r" || c === "	";
}
function isHex(c) {
	return c >= "0" && c <= "9" || c >= "a" && c <= "f" || c >= "A" && c <= "F";
}
/**
* The view. A streaming instance grows through {@link PartialArguments.append};
* {@link PartialArguments.fromText} and {@link PartialArguments.fromObject} build
* sealed instances over a finished call. Every reader is total: an absent or
* differently typed field answers `undefined` (or `false`), never throws.
*/
var PartialArguments = class PartialArguments$1 {
	/** The view of a call with no arguments available. */
	static EMPTY = PartialArguments$1.fromObject({});
	/**
	* View finished argument text without scanning it until a reader asks.
	* @param text - the complete argument JSON text.
	* @returns a sealed view.
	*/
	static fromText(text) {
		const view = new PartialArguments$1();
		view.append(text);
		view.sealed = true;
		return view;
	}
	/**
	* View an already parsed argument payload, such as a PTC dispatch object.
	* @param value - the parsed argument value.
	* @returns a sealed view; a non-object payload has no fields.
	*/
	static fromObject(value) {
		const view = new PartialArguments$1();
		view.object = typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
		view.sealed = true;
		return view;
	}
	/**
	* The source: text so far or a parsed object, plus whether it can still grow.
	* These are the only enumerable fields, so two views over the same source
	* compare equal structurally however far each has been read.
	*/
	chunks = [];
	object;
	sealed = false;
	#ends = [];
	#size = 0;
	#consumed = 0;
	#mode = "root";
	#escape = false;
	#keyStart = 0;
	#keyEscaped = false;
	#key = "";
	#current = null;
	#nestedEnds = [];
	#nestedInString = false;
	#invalidAt;
	#invalidValue = false;
	#entries = /* @__PURE__ */ new Map();
	#order = [];
	#reads = /* @__PURE__ */ new Map();
	/** Whether this view rejects further appends; does not scan text or register reads. */
	get isSealed() {
		return this.sealed;
	}
	/** Whether indexing or a content read found invalid JSON; unread value contents are not validated. */
	get invalid() {
		this.scan();
		return this.#mode === "invalid" || this.#invalidValue;
	}
	/**
	* Retain streamed argument text without scanning or comparing observed answers.
	* @param fragment - the text following every fragment appended before.
	*/
	append(fragment) {
		if (this.sealed) throw new Error("PartialArguments: cannot append to a sealed view");
		if (fragment.length === 0) return;
		this.chunks.push(fragment);
		this.#size += fragment.length;
		this.#ends.push(this.#size);
	}
	/**
	* Reconcile a streamed prefix with authoritative complete text without joining the fragments.
	* @param text - the final argument text, which replaces missing or conflicting deltas.
	* @returns this view sealed with its caches retained when every character matches; otherwise a new sealed view.
	*/
	settle(text) {
		if (this.object !== void 0 || text.length !== this.#size) return PartialArguments$1.fromText(text);
		let offset = 0;
		for (const chunk of this.chunks) {
			if (!text.startsWith(chunk, offset)) return PartialArguments$1.fromText(text);
			offset += chunk.length;
		}
		this.chunks = text.length === 0 ? [] : [text];
		this.#ends = text.length === 0 ? [] : [text.length];
		this.sealed = true;
		return this;
	}
	/**
	* Compare observed answers and advance their publication baseline. Unread views remain unscanned.
	* @returns whether any observed answer changed since its first read or the preceding refresh.
	*/
	refresh() {
		if (this.#reads.size === 0) return false;
		this.scan();
		let changed = false;
		let completions = false;
		for (const read of this.#reads.values()) {
			if (read.completion) {
				completions = true;
				continue;
			}
			changed = this.refreshRead(read) || changed;
		}
		if (completions) {
			for (const read of this.#reads.values()) if (read.completion) changed = this.refreshRead(read) || changed;
		}
		if (this.sealed) this.#reads.clear();
		return changed;
	}
	refreshRead(read) {
		const now = read.answer();
		if (Object.is(now, read.last)) return false;
		read.last = now;
		return true;
	}
	/**
	* Check whether no further fields can arrive.
	* @returns whether the outer object closed, indexing failed, or the view is sealed; unread values are not validated.
	*/
	closed() {
		return this.remember("closed", "", () => this.closedNow());
	}
	/**
	* List discovered fields in first-appearance order.
	* @returns top-level keys seen so far, in first-appearance order.
	*/
	keys() {
		return this.remember("keys", "", () => this.keysNow(), (keys) => keys.length);
	}
	/**
	* Check whether a top-level field has appeared.
	* @param key - argument name.
	* @returns whether the field has appeared (a string opened or another value began).
	*/
	has(key) {
		return this.remember("has", key, () => this.hasNow(key));
	}
	/**
	* Check whether a field's closing delimiter has arrived, without validating its contents.
	* @param key - argument name.
	* @returns whether its delimiter arrived and no content reader has reported an error for this value.
	*/
	complete(key) {
		return this.remember("complete", key, () => this.completeNow(key));
	}
	/**
	* Read string length without materializing its text.
	* @param key - argument name.
	* @param options - change granularity for a streaming string.
	* @returns decoded UTF-16 length of the string field so far; undefined when absent or not a string.
	*/
	stringLength(key, options) {
		const step = Math.max(1, Math.floor(options?.step ?? 1));
		const offset = options?.offset ?? 0;
		return this.remember(`length:${step}:${offset}`, key, () => this.lengthNow(key), (length) => length === void 0 ? void 0 : Math.ceil((length + offset) / step));
	}
	/**
	* Check a string against a decoded UTF-16 length limit without materializing it.
	* @param key - argument name.
	* @param maxLength - decoded UTF-16 limit, floored to at least zero.
	* @returns whether the string is longer than the limit; false when absent or not a string.
	*/
	stringExceeds(key, maxLength) {
		const limit = Math.max(0, Math.floor(maxLength));
		return this.remember(`exceeds:${limit}`, key, () => (this.lengthNow(key, limit + 1) ?? 0) > limit);
	}
	/**
	* Read a decoded string, including a streaming prefix.
	* @param key - argument name.
	* @returns the string field's decoded text so far; undefined when absent or not a string.
	*/
	text(key) {
		return this.remember("text", key, () => this.textNow(key));
	}
	/**
	* Read at most the first decoded UTF-16 units of a string.
	* @param key - argument name.
	* @param maxLength - maximum decoded UTF-16 length, floored to at least one.
	* @returns the bounded string prefix; undefined when absent or not a string.
	*/
	textPrefix(key, maxLength) {
		const limit = Math.max(1, Math.floor(maxLength));
		return this.remember(`prefix:${limit}`, key, () => this.textPrefixNow(key, limit));
	}
	/**
	* Read a completed non-string argument.
	* @param key - argument name.
	* @returns the parsed non-string value once it closed; undefined while open, absent, or a string.
	*/
	value(key) {
		return this.remember("value", key, () => this.valueNow(key));
	}
	/** Answer a question and, on a streaming view, remember it for change detection. */
	remember(kind, key, read, comparison) {
		this.scan();
		const result = read();
		if (!this.sealed) {
			const id = `${kind}/${key}`;
			if (!this.#reads.has(id)) this.#reads.set(id, {
				completion: kind === "complete",
				answer: comparison === void 0 ? read : () => comparison(read()),
				last: comparison === void 0 ? result : comparison(result)
			});
		}
		return result;
	}
	closedNow() {
		return this.sealed || this.#mode === "closed" || this.#mode === "invalid";
	}
	keysNow() {
		return this.object === void 0 ? this.#order : Object.keys(this.object);
	}
	hasNow(key) {
		return this.object === void 0 ? this.#entries.has(key) : Object.hasOwn(this.object, key);
	}
	completeNow(key) {
		if (this.object !== void 0) return Object.hasOwn(this.object, key);
		const entry = this.#entries.get(key);
		return entry !== void 0 && entry.end >= 0 && (entry.kind === "string" ? entry.invalidAt === void 0 : !entry.invalid);
	}
	lengthNow(key, limit = Number.POSITIVE_INFINITY) {
		if (this.object !== void 0) {
			const field = Object.hasOwn(this.object, key) ? this.object[key] : void 0;
			return typeof field === "string" ? field.length : void 0;
		}
		const entry = this.#entries.get(key);
		if (entry?.kind !== "string") return void 0;
		if (entry.text !== void 0 && entry.text.at === entry.end) return entry.text.length;
		const read = entry.length ??= {
			at: entry.start,
			length: 0,
			text: ""
		};
		this.readString(entry, read, limit, false);
		return read.length;
	}
	textNow(key) {
		if (this.object !== void 0) {
			const field = Object.hasOwn(this.object, key) ? this.object[key] : void 0;
			return typeof field === "string" ? field : void 0;
		}
		const entry = this.#entries.get(key);
		if (entry?.kind !== "string") return void 0;
		if (entry.text === void 0 && entry.end >= 0 && entry.needsDecoding && entry.invalidAt === void 0) {
			let text;
			try {
				text = JSON.parse(`"${this.slice(entry.start, entry.end)}"`);
			} catch (_error) {}
			if (text !== void 0) entry.text = {
				at: entry.end,
				length: text.length,
				text
			};
		}
		const read = entry.text ??= {
			at: entry.start,
			length: 0,
			text: ""
		};
		this.readString(entry, read, Number.POSITIVE_INFINITY, true);
		return read.text;
	}
	textPrefixNow(key, maxLength) {
		if (this.object !== void 0) {
			const field = Object.hasOwn(this.object, key) ? this.object[key] : void 0;
			return typeof field === "string" ? field.slice(0, maxLength) : void 0;
		}
		const entry = this.#entries.get(key);
		if (entry?.kind !== "string") return void 0;
		const prefixes = entry.prefixes ??= /* @__PURE__ */ new Map();
		let read = prefixes.get(maxLength);
		if (read === void 0) {
			read = {
				at: entry.start,
				length: 0,
				text: ""
			};
			prefixes.set(maxLength, read);
		}
		this.readString(entry, read, maxLength, true);
		return read.text;
	}
	valueNow(key) {
		if (this.object !== void 0) {
			if (!Object.hasOwn(this.object, key)) return void 0;
			const field = this.object[key];
			return typeof field === "string" ? void 0 : field;
		}
		const entry = this.#entries.get(key);
		if (entry?.kind !== "value" || entry.end < 0 || entry.invalid) return void 0;
		if (entry.parsed === void 0) try {
			entry.parsed = JSON.parse(this.slice(entry.start, entry.end));
		} catch (_error) {
			entry.invalid = true;
			this.#invalidValue = true;
		}
		return entry.parsed;
	}
	chunkAt(at) {
		let low = 0;
		let high = this.#ends.length;
		while (low < high) {
			const mid = low + high >>> 1;
			if (this.#ends[mid] <= at) low = mid + 1;
			else high = mid;
		}
		return low;
	}
	/** Materialize only a requested range, never the cumulative source. */
	slice(start, end) {
		if (start >= end) return "";
		const first = this.chunkAt(start);
		const last = this.chunkAt(end - 1);
		const base = first === 0 ? 0 : this.#ends[first - 1];
		if (first === last) return this.chunks[first].slice(start - base, end - base);
		const parts = [this.chunks[first].slice(start - base)];
		for (let i = first + 1; i < last; i++) parts.push(this.chunks[i]);
		parts.push(this.chunks[last].slice(0, end - this.#ends[last - 1]));
		return parts.join("");
	}
	readString(entry, read, limit, materialize) {
		const end = Math.min(entry.end < 0 ? this.#consumed : entry.end, entry.invalidAt ?? Number.POSITIVE_INFINITY, this.#invalidAt ?? Number.POSITIVE_INFINITY);
		if (!entry.needsDecoding) {
			const length = Math.min(end - read.at, limit - read.length);
			if (length <= 0) return;
			if (materialize) read.text += this.slice(read.at, read.at + length);
			read.at += length;
			read.length += length;
			return;
		}
		let chunkIndex = this.chunkAt(read.at);
		while (read.at < end && read.length < limit) {
			const base = chunkIndex === 0 ? 0 : this.#ends[chunkIndex - 1];
			const chunk = this.chunks[chunkIndex];
			const remaining = chunk.slice(read.at - base, Math.min(chunk.length, end - base));
			const boundary = remaining.search(CONTENT_ESCAPE);
			const length = Math.min(boundary < 0 ? remaining.length : boundary, limit - read.length);
			if (length > 0) {
				if (materialize) read.text += remaining.slice(0, length);
				read.at += length;
				read.length += length;
				if (read.at === base + chunk.length) chunkIndex++;
				continue;
			}
			const type = remaining.length > 1 ? remaining[1] : read.at + 1 < end ? this.chunks[chunkIndex + 1][0] : void 0;
			let decoded;
			let width = 2;
			if (remaining[0] === "\\" && type === void 0 && entry.end < 0) return;
			if (remaining[0] === "\\" && type === "u") {
				const hex = this.slice(read.at + 2, Math.min(end, read.at + 6));
				let valid = true;
				for (let i = 0; i < hex.length; i++) if (!isHex(hex[i])) valid = false;
				if (valid) {
					if (hex.length < 4 && entry.end < 0) return;
					if (hex.length === 4) decoded = String.fromCharCode(Number.parseInt(hex, 16));
				}
				width = 6;
			} else if (remaining[0] === "\\" && type !== void 0) decoded = SIMPLE_ESCAPES[type];
			if (decoded === void 0) {
				entry.invalidAt = read.at;
				this.#invalidValue = true;
				return;
			}
			if (materialize) read.text += decoded;
			read.length++;
			read.at += width;
			while (chunkIndex < this.chunks.length && read.at >= this.#ends[chunkIndex]) chunkIndex++;
		}
	}
	/** Locate new field ranges without decoding or parsing their contents. */
	scan() {
		if (this.object !== void 0 || this.#consumed === this.#size) return;
		for (let i = this.chunkAt(this.#consumed); i < this.chunks.length && this.#invalidAt === void 0; i++) {
			const pending = this.chunks[i];
			const base = i === 0 ? 0 : this.#ends[i - 1];
			for (let index = this.#consumed - base; index < pending.length && this.#mode !== "invalid"; index++) {
				if (this.#mode === "string" || this.#mode === "nested" && this.#nestedInString) {
					const end = this.stringBoundary(pending, index);
					this.#consumed += end - index;
					index = end;
					if (index === pending.length) break;
				}
				this.step(pending[index], this.#consumed);
				this.#consumed++;
			}
		}
	}
	/** Only raw quotes and their preceding backslash runs can terminate a string. */
	stringBoundary(fragment, start) {
		let at = start;
		while (true) {
			const quote = fragment.indexOf("\"", at);
			const end = quote < 0 ? fragment.length : quote;
			if (this.#mode === "string") {
				const entry = this.#current;
				if (!entry.needsDecoding && CONTENT_ESCAPE.test(fragment.slice(at, end))) entry.needsDecoding = true;
			}
			let slashStart = end;
			while (slashStart > at && fragment[slashStart - 1] === "\\") slashStart--;
			const escaped = (end - slashStart) % 2 === 1 !== (slashStart === at && this.#escape);
			this.#escape = quote < 0 && escaped;
			if (quote < 0 || !escaped) return end;
			at = quote + 1;
		}
	}
	step(c, at) {
		switch (this.#mode) {
			case "root":
				if (isWhitespace(c)) return;
				if (c === "{") {
					this.#mode = "key-or-end";
					return;
				}
				this.fail();
				return;
			case "key-or-end":
				if (isWhitespace(c)) return;
				if (c === "}") {
					this.#mode = "closed";
					return;
				}
				if (c === "\"") {
					this.beginKey(at);
					return;
				}
				this.fail();
				return;
			case "key-only":
				if (isWhitespace(c)) return;
				if (c === "\"") {
					this.beginKey(at);
					return;
				}
				this.fail();
				return;
			case "key":
				this.stepKey(c, at);
				return;
			case "colon":
				if (isWhitespace(c)) return;
				if (c === ":") {
					this.#mode = "value";
					return;
				}
				this.fail();
				return;
			case "value":
				this.beginValue(c, at);
				return;
			case "string": {
				const entry = this.#current;
				entry.end = at;
				this.#current = null;
				this.#mode = "comma-or-end";
				return;
			}
			case "scalar":
				this.stepScalar(c, at);
				return;
			case "nested":
				this.stepNested(c, at);
				return;
			case "comma-or-end":
				if (isWhitespace(c)) return;
				if (c === ",") {
					this.#mode = "key-only";
					return;
				}
				if (c === "}") {
					this.#mode = "closed";
					return;
				}
				this.fail();
				return;
			case "closed":
				if (isWhitespace(c)) return;
				this.fail();
				return;
			case "invalid": return;
			default: assertNever(this.#mode);
		}
	}
	fail() {
		this.#invalidAt = this.#consumed;
		this.#mode = "invalid";
		this.#current = null;
	}
	beginKey(at) {
		this.#mode = "key";
		this.#keyStart = at + 1;
		this.#keyEscaped = false;
		this.#escape = false;
	}
	stepKey(c, at) {
		if (c < " ") {
			this.fail();
			return;
		}
		if (this.#escape) {
			this.#escape = false;
			return;
		}
		if (c === "\\") {
			this.#escape = true;
			this.#keyEscaped = true;
			return;
		}
		if (c !== "\"") return;
		const raw = this.slice(this.#keyStart, at);
		if (this.#keyEscaped) try {
			this.#key = JSON.parse(`"${raw}"`);
		} catch (_error) {
			this.fail();
			return;
		}
		else this.#key = raw;
		this.#mode = "colon";
	}
	open(entry) {
		if (!this.#entries.has(this.#key)) this.#order.push(this.#key);
		this.#entries.set(this.#key, entry);
		this.#current = entry;
	}
	beginValue(c, at) {
		if (isWhitespace(c)) return;
		if (c === "\"") {
			this.open({
				kind: "string",
				start: at + 1,
				end: -1,
				needsDecoding: false,
				invalidAt: void 0,
				length: void 0,
				text: void 0,
				prefixes: void 0
			});
			this.#escape = false;
			this.#mode = "string";
			return;
		}
		if (c === "}" || c === "," || c === ":" || c === "]") {
			this.fail();
			return;
		}
		this.open({
			kind: "value",
			start: at,
			end: -1,
			parsed: void 0,
			invalid: false
		});
		if (c === "{" || c === "[") {
			this.#mode = "nested";
			this.#nestedEnds = [c === "{" ? "}" : "]"];
			this.#nestedInString = false;
			this.#escape = false;
			return;
		}
		this.#mode = "scalar";
	}
	stepScalar(c, at) {
		if (c !== "," && c !== "}" && !isWhitespace(c)) return;
		this.closeValue(at);
		this.#mode = c === "," ? "key-only" : c === "}" ? "closed" : "comma-or-end";
	}
	stepNested(c, at) {
		if (this.#nestedInString) {
			this.#nestedInString = false;
			return;
		}
		if (c === "\"") {
			this.#nestedInString = true;
			return;
		}
		if (c === "{" || c === "[") {
			this.#nestedEnds.push(c === "{" ? "}" : "]");
			return;
		}
		if (c === "}" || c === "]") {
			if (this.#nestedEnds.pop() !== c) {
				this.fail();
				return;
			}
			if (this.#nestedEnds.length === 0) {
				this.closeValue(at + 1);
				this.#mode = "comma-or-end";
			}
		}
	}
	closeValue(end) {
		const entry = this.#current;
		entry.end = end;
		this.#current = null;
	}
};
/** Duplicate-install-safe JSON and immutable-value helpers. @module @deepseek-ai/dsh-util-values */
/**
* Mark an unreachable closed-union branch.
* @param value - impossible value; an unhandled typed variant fails at the call site.
* @param context - optional switch-site label included in the failure message.
* @returns never; a runtime value that escaped its type always throws.
*/
function assertNever(value, context) {
	const rendered = JSON.stringify(value) ?? String(value);
	throw new Error(`unreachable variant${context ? ` in ${context}` : ""}: ${rendered}`);
}

//#endregion
//#region node_modules/@deepseek-ai/dsh-session/lib/index.js
/**
* Surface layer on top of the session event log: an ordered view of events
* that produce LLM messages. The append-only log remains the source of truth.
*
* Browser-safe: `types.ts` re-exports this module and web clients import that
* entry, so it must stay free of `node:` imports (they break the vite bundle).
*
* @module @deepseek-ai/dsh-session/surface
*/
/** Runtime counterpart of the message-producing event union. */
const SURFACE_EVENT_TYPES = new Set([
	"system/message",
	"developer/message",
	"user/message",
	"assistant/message",
	"tool/result"
]);
/**
* Narrow an event to a surface-eligible event carrying its required marker.
* @param event - event to test.
* @returns true when both the type and marker identify a surface event.
*/
function isSurfaceEvent(event) {
	if (!SURFACE_EVENT_TYPES.has(event.type)) return false;
	return event.surfaceOp !== void 0;
}
/**
* Narrow an event to an append-origin surface event: one that entered the
* surface at its own log position and was never itself a replacement copy.
*
* The model-visible surface deliberately shadows replaced ranges, so it is the
* wrong source for a human transcript — a landed replacement would erase
* conversation the user already saw. Append-origin events are that transcript's
* durable source material; replacement copies stay model-only.
* @param event - event to test.
* @returns true when the event appended to the surface tail.
*/
function isAppendSurfaceEvent(event) {
	return isSurfaceEvent(event) && event.surfaceOp === "append";
}

//#endregion
//#region lib/types/client/strip/definition.js
/** Renderer dispatch key; see the ordering contract above before changing it. */
const FAVORITE_STRIP_KIND = "favorite-strip";
/**
* Join the text blocks of one message the way the built-in copy action does,
* so the saved text is exactly what the user sees.
* @param content - message content blocks.
* @returns the joined plain text.
*/
function messageText(content) {
	if (!Array.isArray(content)) return "";
	const texts = [];
	for (const block of content) {
		const candidate = block;
		if (candidate.type === "text" && typeof candidate.text === "string") texts.push(candidate.text);
	}
	return texts.join("");
}
/** One bookmark strip per user-authored message with visible text. */
const favoriteStripDefinition = {
	kind: FAVORITE_STRIP_KIND,
	target: "chat",
	match: (event) => {
		if (event.type !== "user/message" || !isAppendSurfaceEvent(event)) return null;
		if (event.data.source.kind !== "user") return null;
		return messageText(event.data.content).trim() === "" ? null : {
			id: String(event.data.id),
			role: "start"
		};
	},
	start: (_context, match) => {
		if (match.event.type !== "user/message") throw new Error("favorite-strip start requires user/message");
		return {
			text: messageText(match.event.data.content),
			seq: match.event.seq
		};
	},
	update: (context) => context.state,
	buildViewNode: (context) => {
		if (context.state === void 0 || context.start === void 0) return null;
		const location = context.start.location;
		return {
			key: context.key,
			kind: FAVORITE_STRIP_KIND,
			id: context.id,
			target: "chat",
			anchorSeq: context.start.event.seq,
			location,
			visibility: "visible",
			data: context.state
		};
	}
};

//#endregion
//#region lib/types/client/trigger/source.js
/** Source name; a picked chip routes back through it at submit time. */
const FAVORITES_SOURCE_NAME = "favorites";
/** Rows rendered for one query, at most. */
const CANDIDATE_LIMIT = 50;
/**
* Menu position among `@` sources. The menu lays groups out by ascending
* `order`, and the file/session source (`ui-reference`) declares none (0), so
* a negative value is what lifts saved prompts to the top of the `@` menu.
*/
const FAVORITES_SOURCE_ORDER = -100;
/** Longest row preview, in code points. */
const PREVIEW_LIMIT = 60;
/**
* Build the saved-prompt trigger source.
* @param state - current store snapshot, read per keystroke.
* @param t - dictionary-bound translator.
* @returns the source registered on `ctx.inputTriggers`.
*/
function createFavoritesSource(state, t) {
	return {
		trigger: "@",
		name: FAVORITES_SOURCE_NAME,
		order: FAVORITES_SOURCE_ORDER,
		showGroupTitle: false,
		candidates: (_session, req) => {
			const query = req.query.trim().toLowerCase();
			const items = [...state().items].sort((left, right) => right.createdAt - left.createdAt);
			const matched = query === "" ? items : items.filter((item) => item.text.toLowerCase().includes(query));
			const taken = /* @__PURE__ */ new Set();
			const rows = matched.slice(0, CANDIDATE_LIMIT).map((item) => {
				const name = item.name ?? candidateName(item.text, taken);
				taken.add(name);
				return {
					name,
					label: name,
					description: previewText(item.text, PREVIEW_LIMIT),
					section: t("group"),
					icon: IconBookmarkOutline16,
					value: item.id
				};
			});
			return Promise.resolve(rows);
		},
		onPick: (pick) => {
			const id = pick.candidate.value;
			const record = id === void 0 ? void 0 : state().items.find((item) => item.id === id);
			if (record === void 0) return void 0;
			if (record.name === void 0) return { text: record.text };
			return { insert: {
				source: FAVORITES_SOURCE_NAME,
				ref: record.name,
				label: pick.candidate.label ?? pick.candidate.name,
				clipboardText: `@${record.name}`
			} };
		},
		codec: {
			clipboardText: (ref) => `@${ref}`,
			serialize: (ref) => Promise.resolve(`@${ref}`)
		}
	};
}

//#endregion
//#region lib/types/schema.js
/** Same-origin HTTP route serving the browser half. */
const PROMPT_ROUTE = "/favorite-prompts";

//#endregion
//#region lib/types/client/transport.js
/**
* Call the route and unwrap one JSON answer.
* @param path - route path, query included.
* @param init - fetch options.
* @returns the successful answer.
*/
async function call(path, init) {
	const response = await fetch(path, {
		headers: { "content-type": "application/json" },
		...init
	});
	const answer = await response.json();
	if (!response.ok || answer.ok !== true) throw new Error(answer.error ?? `HTTP ${response.status}`);
	return answer;
}
/** The live transport. */
const promptTransport = {
	list: async () => (await call(PROMPT_ROUTE, { method: "GET" })).items ?? [],
	create: async (text, source) => {
		return (await call(PROMPT_ROUTE, {
			method: "POST",
			body: JSON.stringify(source === void 0 ? { text } : {
				text,
				source
			})
		})).item;
	},
	update: async (id, text) => {
		return (await call(PROMPT_ROUTE, {
			method: "PATCH",
			body: JSON.stringify({
				id,
				text
			})
		})).item;
	},
	rename: async (id, name) => {
		return (await call(PROMPT_ROUTE, {
			method: "PATCH",
			body: JSON.stringify({
				id,
				name
			})
		})).item;
	},
	restore: async (record) => {
		return (await call(PROMPT_ROUTE, {
			method: "PUT",
			body: JSON.stringify(record)
		})).item;
	},
	remove: async (id) => {
		await call(`${PROMPT_ROUTE}?id=${encodeURIComponent(id)}`, { method: "DELETE" });
	}
};

//#endregion
//#region lib/types/client/store.js
/**
* Index the current list by normalized text. The oldest record wins, so a
* duplicate keeps one stable identity across rebuilds.
* @param items - current records.
* @returns the lookup map.
*/
function indexByText(items) {
	const index = /* @__PURE__ */ new Map();
	for (const record of [...items].sort((left, right) => left.createdAt - right.createdAt)) {
		const key = normalizeText(record.text);
		if (!index.has(key)) index.set(key, record);
	}
	return index;
}
/**
* Create the store and its actions.
* @param transport - route transport; tests pass an in-memory double.
* @returns the shared store handle.
*/
function createFavoritesStore(transport = promptTransport) {
	const state = (0, __deepseek_ai_dsh_client_store.createSnapshotStore)({
		status: "loading",
		items: [],
		byText: /* @__PURE__ */ new Map()
	});
	const publish = (items) => {
		const sorted = [...items].sort((left, right) => right.createdAt - left.createdAt);
		state.set({
			status: "ready",
			items: sorted,
			byText: indexByText(sorted)
		});
	};
	const refresh = async () => {
		try {
			publish(await transport.list());
			return true;
		} catch (error) {
			state.set({
				status: "error",
				items: [],
				byText: /* @__PURE__ */ new Map(),
				error: error instanceof Error ? error.message : String(error)
			});
			return false;
		}
	};
	const mutate = async (operation) => {
		try {
			await operation();
		} catch {
			return false;
		}
		if (state.getSnapshot().status === "ready") await refresh();
		return true;
	};
	return {
		state,
		actions: {
			refresh,
			add: (text, source) => mutate(() => transport.create(text, source)),
			update: (id, text) => mutate(() => transport.update(id, text)),
			rename: async (id, name) => {
				try {
					await transport.rename(id, name);
				} catch (error) {
					return {
						ok: false,
						error: error instanceof Error ? error.message : String(error)
					};
				}
				if (state.getSnapshot().status === "ready") await refresh();
				return { ok: true };
			},
			remove: async (id) => {
				const record = state.getSnapshot().items.find((item) => item.id === id) ?? null;
				if (record === null) return null;
				return await mutate(() => transport.remove(id)) ? record : null;
			},
			restore: (record) => mutate(() => transport.restore(record))
		}
	};
}

//#endregion
//#region lib/types/client/locales.js
/** Copy dictionaries for the favorite-prompts plugin. */
/** Simplified Chinese dictionary and key source of truth. */
const zh = {
	"nav": "收藏提示词",
	"group": "收藏",
	"strip.cites": "引用了",
	"strip.citesSeparator": "、",
	"strip.notFound": "（未找到）",
	"strip.omitted": "另有 {count} 条未展开",
	"strip.expand": "展开引用的提示词",
	"strip.collapse": "收起引用的提示词",
	"strip.favorite": "收藏这条提示词",
	"strip.unfavorite": "取消收藏",
	"strip.undo": "撤销",
	"strip.undone": "已取消收藏",
	"strip.added": "已收藏",
	"strip.failed": "操作失败，请重试",
	"settings.new": "新增收藏",
	"settings.empty": "还没有收藏。在任意一条自己发出的消息下方点书签图标即可收藏。",
	"settings.unavailable": "收藏服务不可用：{reason}",
	"settings.loading": "正在读取收藏…",
	"settings.save": "保存",
	"settings.cancel": "取消",
	"settings.edit": "编辑",
	"settings.delete": "删除",
	"settings.confirmDelete": "确认删除",
	"settings.name": "名字",
	"settings.text": "提示词正文",
	"settings.namePlaceholder": "用于 @ 引用的名字（字母、数字、中文或连字符）",
	"settings.renameFailed": "改名失败：{reason}",
	"settings.placeholder": "粘贴或输入一段提示词",
	"settings.createdAt": "收藏于 {time}"
};
/** English dictionary checked against the Chinese key set. */
const en = {
	"nav": "Saved prompts",
	"group": "Saved",
	"strip.cites": "Cites",
	"strip.citesSeparator": ", ",
	"strip.notFound": " (not found)",
	"strip.omitted": "{count} more not expanded",
	"strip.expand": "Show cited prompts",
	"strip.collapse": "Hide cited prompts",
	"strip.favorite": "Save this prompt",
	"strip.unfavorite": "Remove from saved",
	"strip.undo": "Undo",
	"strip.undone": "Removed",
	"strip.added": "Saved",
	"strip.failed": "Failed, please retry",
	"settings.new": "New saved prompt",
	"settings.empty": "Nothing saved yet. Use the bookmark button under any message you sent.",
	"settings.unavailable": "Saved prompts are unavailable: {reason}",
	"settings.loading": "Reading saved prompts…",
	"settings.save": "Save",
	"settings.cancel": "Cancel",
	"settings.edit": "Edit",
	"settings.delete": "Delete",
	"settings.confirmDelete": "Confirm delete",
	"settings.name": "Name",
	"settings.text": "Prompt text",
	"settings.namePlaceholder": "Name used by @ mentions (letters, digits, CJK, hyphens)",
	"settings.renameFailed": "Rename failed: {reason}",
	"settings.placeholder": "Paste or type a prompt",
	"settings.createdAt": "Saved {time}"
};
/** Dictionary namespace owned by this plugin. */
const NS = "favoritePrompts";

//#endregion
//#region lib/types/client/index.js
/** Services the browser half reads; the fiber waits for all four. */
const inject = [
	"slots",
	"locale",
	"uiConversation",
	"inputTriggers"
];
/**
* Wire the store and the three contributions.
* @param ctx - browser context carrying the slot registry and the two registries.
*/
function apply(ctx) {
	ctx.effect(() => ctx.locale.register(NS, {
		zh,
		en
	}), "favorite-prompts: dictionaries");
	const t = ctx.locale.bind(NS);
	const favorites = createFavoritesStore();
	favorites.actions.refresh();
	ctx.effect(() => {
		const onFocus = () => {
			favorites.actions.refresh();
		};
		window.addEventListener("focus", onFocus);
		return () => {
			window.removeEventListener("focus", onFocus);
		};
	}, "favorite-prompts: focus refresh");
	ctx.effect(() => ctx.uiConversation.events.register(favoriteStripDefinition), "favorite-prompts: strip definition");
	ctx.effect(() => ctx.slots.inject("conversation.chat.node", () => ctx.slots.register({
		name: "conversation.chat.node",
		key: FAVORITE_STRIP_KIND,
		locale: NS,
		inject: () => ({
			hooks: { favorites: favorites.state },
			actions: favorites.actions
		})
	}, FavoriteStrip)), "favorite-prompts: strip slot");
	const inputTriggers = ctx.get("inputTriggers");
	ctx.effect(() => inputTriggers.registerSource(createFavoritesSource(() => favorites.state.getSnapshot(), t)), "favorite-prompts: @ source");
	ctx.effect(() => ctx.slots.inject("settings.section", () => ctx.slots.register({
		name: "settings.section",
		id: "favorite-prompts",
		order: 30,
		label: () => t("nav"),
		locale: NS,
		inject: () => ({
			hooks: { favorites: favorites.state },
			actions: favorites.actions
		})
	}, FavoritesSettingsPage)), "favorite-prompts: settings section");
}

//#endregion
exports.apply = apply;
exports.inject = inject;
return module.exports; } });
//# sourceMappingURL=client.js.map