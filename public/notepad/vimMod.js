// VimMod：只绑定一个 textarea 的 Vim 键位模块。
// 用法：const vim = new VimMod(textarea, options?)；销毁：vim.destroy()
// 导出：浏览器 window.VimMod；CommonJS require("./vimMod.js")
(function (root, factory) {
	const VimMod = factory(root);
	if (typeof module === "object" && module.exports) module.exports = VimMod;
	if (root) root.VimMod = VimMod;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
	"use strict";

	const STYLE_ID = "vimmod-styles";
	const DEFAULTS = {
		settingsKey: "vimmod.settings", // localStorage 键名；null 表示不持久化
		showStatusBar: true, // 初始状态栏是否显示，运行时可用 :set 切换
		dragDropTarget: undefined, // 默认绑定 textarea 父元素；传 document 或元素可覆盖；null 关闭
		warnOnUnload: false, // 未保存离开提醒；其他项目内嵌时建议关掉
		onQuit: null, // 提供后 :q / :wq 调用它，否则回退 window.close()
	};

	class VimMod {
		constructor(textarea, options = {}) {
			if (!textarea || String(textarea.tagName).toUpperCase() !== "TEXTAREA") {
				throw new TypeError("VimMod 需要一个 textarea 元素");
			}
			if (!textarea.parentElement) {
				throw new Error(
					"VimMod 需要 textarea 已插入 DOM（具有 parentElement）",
				);
			}
			this.editor = textarea;
			this.doc = textarea.ownerDocument;
			this.win = this.doc.defaultView || root;
			this.options = Object.assign({}, DEFAULTS, options);
			this.dragTarget =
				this.options.dragDropTarget === undefined
					? textarea.parentElement
					: this.options.dragDropTarget;
			this._listeners = [];
			this._originalStyle = {
				fontFamily: textarea.style.fontFamily,
				fontSize: textarea.style.fontSize,
				fontStyle: textarea.style.fontStyle,
				fontWeight: textarea.style.fontWeight,
			};

			this._createUI();
			const cs = this.win.getComputedStyle(textarea);
			this.fontFamily = cs.fontFamily || "Consolas";
			this.fontSize = parseFloat(cs.fontSize) || 16;
			this.fontStyle = [
				cs.fontStyle.includes("italic") ? "italic" : "",
				parseInt(cs.fontWeight, 10) >= 600 ? "bold" : "",
			]
				.filter(Boolean)
				.join(" ");

			// 文件状态
			this.fileName = "无标题";
			this.filePath = null;
			this.isModified = false;
			this.savedContent = "";

			// 模式状态
			this.mode = "normal";
			this._cursor = 0;
			this.anchor = 0;
			this.lastVisual = null;
			this.count = "";
			this.operator = "";
			this.pending = "";
			this.objectPrefix = "";
			this.pendingRegister = "";
			this.register = { text: "", type: "char" };
			this.namedRegisters = {};
			this.lastFind = null;
			this.searchPattern = "";
			this.searchDir = 1;
			this.repeatable = null;
			this.marks = {};
			this.insertStartContent = "";

			// 命令行状态
			this.cmdKind = ":";
			this.cmdHistory = [];
			this.cmdHistoryIndex = 0;

			// 设置（字体继承 textarea 的计算样式；fontStyle 仅由 :set 修改）
			this.statusBarVisible = this.options.showStatusBar;

			// 撤销历史
			this.history = [];
			this.historyIndex = -1;
			this.maxHistorySize = 100;

			// 文本索引缓存
			this.lineOffsets = [0];
			this.lineOffsetsDirty = true;
			this.wordCache = null;
			this.wordCacheDirty = true;

			this.messageTimer = null;

			this.loadSettings();
			this.bindEvents();
			this.applyFont();
			this.saveToHistory();
			this.updateTitle();
			this.setMode("normal");
		}

		// ---------- 初始化 ----------
		// 生成模块所需的全部 UI，不要求宿主页面提供任何额外元素
		_createUI() {
			const doc = this.doc;
			this._ensureStyles();

			this.commandLine = doc.createElement("div");
			this.commandLine.className = "vimmod-command-line";
			this.commandPrefixEl = doc.createElement("span");
			this.commandPrefixEl.className = "vimmod-cmd-prefix";
			this.commandInput = doc.createElement("input");
			this.commandInput.type = "text";
			this.commandInput.className = "vimmod-cmd-input";
			this.commandInput.spellcheck = false;
			this.commandInput.autocomplete = "off";
			this.commandInput.autocapitalize = "off";
			this.commandInput.setAttribute("aria-label", "Vim 命令行");
			this.commandLine.append(this.commandPrefixEl, this.commandInput);

			this.statusBar = doc.createElement("div");
			this.statusBar.className = "vimmod-status-bar";
			const left = doc.createElement("div");
			left.className = "vimmod-status-left";
			const right = doc.createElement("div");
			right.className = "vimmod-status-right";
			this.statusLineColumn = doc.createElement("span");
			this.statusCharCount = doc.createElement("span");
			this.statusShowCmd = doc.createElement("span");
			this.statusMode = doc.createElement("span");
			this.titleFile = doc.createElement("span");
			left.append(this.statusLineColumn, this.statusCharCount);
			right.append(this.titleFile, this.statusShowCmd, this.statusMode);
			this.statusBar.append(left, right);

			this.fileInput = doc.createElement("input");
			this.fileInput.type = "file";
			this.fileInput.accept = ".txt,.text";
			this.fileInput.className = "vimmod-file-input";
			this.fileInput.hidden = true;

			const parent = this.editor.parentElement;
			parent.insertBefore(this.commandLine, this.editor.nextSibling);
			parent.insertBefore(this.statusBar, this.commandLine.nextSibling);
			(doc.body || doc.documentElement).appendChild(this.fileInput);
		}

		_ensureStyles() {
			let style = this.doc.getElementById(STYLE_ID);
			if (!style) {
				style = this.doc.createElement("style");
				style.id = STYLE_ID;
				style.dataset.vimmodUsers = "0";
				style.textContent = [
					'.vimmod-command-line{display:none;box-sizing:border-box;height:24px;align-items:center;padding:0 8px;font-family:var(--vimmod-font,Consolas,"Courier New",monospace);font-size:13px;color:var(--vimmod-text,#ccc);background:var(--vimmod-bg,#2d2d30);border-top:1px solid var(--vimmod-border,#3c3c3c)}',
					".vimmod-command-line.vimmod-active{display:flex}",
					".vimmod-cmd-prefix{margin-right:2px;color:var(--vimmod-accent,#0078d4);font-weight:600}",
					".vimmod-cmd-input{flex:1;min-width:0;border:0;outline:none;background:transparent;color:inherit;font:inherit;caret-color:var(--vimmod-cursor,#9cdcfe)}",
					".vimmod-status-bar{display:flex;justify-content:space-between;align-items:center;box-sizing:border-box;height:24px;padding:0 8px;font-size:12px;color:var(--vimmod-text,#ccc);background:var(--vimmod-border,#3c3c3c);border-top:1px solid var(--vimmod-border,#3c3c3c)}",
					".vimmod-status-bar.vimmod-hidden{display:none}",
					".vimmod-status-left,.vimmod-status-right{display:flex;gap:16px}",
					".vimmod-error{color:var(--vimmod-error,#f48771)}",
					".vimmod-block-cursor::selection{background:var(--vimmod-cursor,#9cdcfe);color:var(--vimmod-bg,#2d2d30)}",
					".vimmod-file-input{display:none!important}",
					".vimmod-drag-over{outline:2px dashed var(--vimmod-accent,#0078d4);outline-offset:-2px}",
				].join("\n");
				(this.doc.head || this.doc.documentElement).appendChild(style);
			}
			style.dataset.vimmodUsers = String(
				Number(style.dataset.vimmodUsers || 0) + 1,
			);
			this._styleEl = style;
		}

		_on(target, type, handler) {
			if (!target) return;
			target.addEventListener(type, handler);
			this._listeners.push([target, type, handler]);
		}

		bindEvents() {
			this._on(this.editor, "keydown", (e) => this.handleKeyDown(e));
			this._on(this.editor, "input", () => this.handleInput());
			this._on(this.editor, "click", () => this.syncCursorFromEditor());
			this._on(this.editor, "scroll", () => this.updateStatus());

			this._on(this.commandInput, "keydown", (e) => this.handleCommandKey(e));
			this._on(this.fileInput, "change", (e) => this.openFile(e));

			this._on(this.dragTarget, "dragover", (e) => this.handleDragOver(e));
			this._on(this.dragTarget, "drop", (e) => this.handleDrop(e));
			this._on(this.dragTarget, "dragleave", (e) => this.handleDragLeave(e));
			if (this.options.warnOnUnload)
				this._on(this.win, "beforeunload", (e) => this.handleBeforeUnload(e));
		}

		// 移除生成的元素、事件和内联字体样式，宿主页面无需清理
		destroy() {
			this.clearTimeout();
			for (const [target, type, handler] of this._listeners) {
				target.removeEventListener(type, handler);
			}
			this._listeners = [];
			this.commandLine.remove();
			this.statusBar.remove();
			this.fileInput.remove();
			this.editor.classList.remove("vimmod-block-cursor");
			Object.assign(this.editor.style, this._originalStyle);
			if (this._styleEl) {
				const left = Number(this._styleEl.dataset.vimmodUsers || 0) - 1;
				if (left <= 0) this._styleEl.remove();
				else this._styleEl.dataset.vimmodUsers = String(left);
			}
		}

		// ---------- 模式与光标 ----------
		setMode(mode) {
			this.mode = mode;
			this.count = "";
			this.operator = "";
			this.pending = "";
			this.objectPrefix = "";
			this.statusShowCmd.textContent = "";
			const block = ["normal", "replace", "visual", "vline", "vblock"].includes(
				mode,
			);
			this.editor.classList.toggle("vimmod-block-cursor", block);
			const labels = {
				normal: "普通模式",
				insert: "插入模式",
				replace: "替换模式",
				visual: "可视模式",
				vline: "可视行模式",
				vblock: "可视块模式",
				command: "命令行模式",
			};
			this.statusMode.textContent = labels[mode] || mode;
			this.renderCursor();
			this.updateStatus();
		}

		clearStates() {
			this.count = "";
			this.operator = "";
			this.pending = "";
			this.objectPrefix = "";
			this.pendingRegister = "";
			this.statusShowCmd.textContent = "";
			this.updateStatus();
		}

		renderCursor() {
			const len = this.editor.value.length;
			this._cursor = Math.max(0, Math.min(this._cursor, len));
			let s = this._cursor;
			let e = this._cursor;
			if (this.mode === "normal" || this.mode === "replace") {
				e = Math.min(len, s + 1);
			} else if (["visual", "vline", "vblock"].includes(this.mode)) {
				const a = Math.max(0, Math.min(this.anchor, len));
				s = Math.min(a, this._cursor);
				e = Math.max(a, this._cursor);
				if (this.mode === "vline") {
					const sl = this.getLineNumber(s);
					const el = this.getLineNumber(e);
					s = this.getLineStartPos(sl);
					const next = this.getLineStartPos(el + 1);
					e = next === -1 ? len : next;
					if (e > s && this.editor.value.charAt(e - 1) === "\n") e--;
				} else if (e < len) {
					e++;
				}
			}
			this.editor.setSelectionRange(s, e, "none");
		}

		moveTo(pos, noScroll = false) {
			this._cursor = Math.max(0, Math.min(pos, this.editor.value.length));
			this.renderCursor();
			if (!noScroll) this.ensureVisible(this._cursor);
			this.updateStatus();
		}

		syncCursorFromEditor() {
			this._cursor = this.editor.selectionStart;
			if (this.mode !== "insert") this.anchor = this._cursor;
			this.renderCursor();
			this.updateStatus();
		}

		handleInput() {
			this._cursor = this.editor.selectionStart;
			this.markTextChanged(false);
			this.updateStatus();
		}

		ensureVisible(pos) {
			const lh = this.getLineHeight();
			const line = this.getLineNumber(pos);
			const top = (line - 1) * lh;
			const viewTop = this.editor.scrollTop;
			const viewBottom = viewTop + this.editor.clientHeight;
			if (top < viewTop) this.editor.scrollTop = top;
			else if (top + lh > viewBottom)
				this.editor.scrollTop = top + lh - this.editor.clientHeight;
		}

		showMessage(text, isError = false) {
			this.clearTimeout();
			if (!text) {
				this.statusLineColumn.textContent = `第 ${this.getLineNumber(this._cursor)} 行，第 ${this.getColumnNumber(this._cursor)} 列`;
				this.statusLineColumn.classList.remove("vimmod-error");
				return;
			}
			this.statusLineColumn.textContent = text;
			this.statusLineColumn.classList.toggle("vimmod-error", isError);
			this.messageTimer = setTimeout(() => this.showMessage(""), 3000);
		}

		clearTimeout() {
			if (this.messageTimer) {
				clearTimeout(this.messageTimer);
				this.messageTimer = null;
			}
		}

		getCount() {
			const n = parseInt(this.count, 10);
			return Number.isFinite(n) && n > 0 ? n : 1;
		}

		// ---------- 文本索引 ----------
		ensureLineOffsets() {
			if (!this.lineOffsetsDirty) return;
			const value = this.editor.value;
			const offsets = [0];
			for (let i = 0; i < value.length; i++) {
				if (value.charCodeAt(i) === 10) offsets.push(i + 1);
			}
			this.lineOffsets = offsets;
			this.lineOffsetsDirty = false;
		}

		findLineIndex(pos) {
			const offsets = this.lineOffsets;
			let low = 0;
			let high = offsets.length - 1;
			while (low < high) {
				const mid = Math.floor((low + high + 1) / 2);
				if (offsets[mid] <= pos) low = mid;
				else high = mid - 1;
			}
			return low;
		}

		lineCount() {
			this.ensureLineOffsets();
			return this.lineOffsets.length;
		}

		getLineNumber(pos) {
			this.ensureLineOffsets();
			return (
				this.findLineIndex(
					Math.max(0, Math.min(pos, this.editor.value.length)),
				) + 1
			);
		}

		getColumnNumber(pos) {
			this.ensureLineOffsets();
			const clamped = Math.max(0, Math.min(pos, this.editor.value.length));
			const lineIndex = this.findLineIndex(clamped);
			const lineStart = this.lineOffsets[lineIndex];
			let column = clamped - lineStart;
			if (
				column > 0 &&
				this.editor.value.charAt(lineStart + column - 1) === "\r"
			)
				column--;
			return column + 1;
		}

		getLineStartPos(lineNumber) {
			this.ensureLineOffsets();
			if (lineNumber < 1 || lineNumber > this.lineOffsets.length) return -1;
			return this.lineOffsets[lineNumber - 1];
		}

		getLineEndPos(lineNumber) {
			this.ensureLineOffsets();
			if (lineNumber < 1 || lineNumber > this.lineOffsets.length) return -1;
			const next = this.lineOffsets[lineNumber];
			return next === undefined ? this.editor.value.length : next - 1;
		}

		// 行末 exclusive 位置：指向换行符之前，不把行分隔符算进删除范围
		getLineEndExclusive(lineNumber) {
			const end = this.getLineEndPos(lineNumber);
			if (
				end < this.editor.value.length &&
				this.editor.value.charAt(end) === "\n"
			) {
				return end > 0 && this.editor.value.charAt(end - 1) === "\r"
					? end - 1
					: end;
			}
			return end;
		}

		getPositionFromLineColumn(lineNumber, columnNumber) {
			this.ensureLineOffsets();
			if (lineNumber < 1 || lineNumber > this.lineOffsets.length)
				return this.editor.value.length;
			const start = this.lineOffsets[lineNumber - 1];
			return Math.min(start + columnNumber - 1, this.getLineEndPos(lineNumber));
		}

		getLineStartNonBlank(lineNumber) {
			const start = this.getLineStartPos(lineNumber);
			const end = this.getLineEndPos(lineNumber);
			let p = start;
			while (p < end && /[ \t]/.test(this.editor.value.charAt(p))) p++;
			return p;
		}

		getLineEndNonBlank(lineNumber) {
			const end = this.getLineEndPos(lineNumber);
			let p = end;
			while (p > 0 && /[ \t\r]/.test(this.editor.value.charAt(p - 1))) p--;
			return p;
		}

		// $ 的落点：行内最后一个字符（含行尾空白），不落在换行符上
		getLineLastCharPos(lineNumber) {
			const start = this.getLineStartPos(lineNumber);
			const end = this.getLineEndExclusive(lineNumber);
			return Math.max(start, end - 1);
		}

		// g_ 的落点：行内最后一个非空白字符
		getLineLastNonBlankPos(lineNumber) {
			const start = this.getLineStartPos(lineNumber);
			return Math.max(start, this.getLineEndNonBlank(lineNumber) - 1);
		}

		getLineHeight() {
			return parseFloat(getComputedStyle(this.editor).lineHeight) || 22;
		}

		firstVisibleLine() {
			return Math.max(
				1,
				Math.floor(this.editor.scrollTop / this.getLineHeight()) + 1,
			);
		}

		visibleLineCount() {
			return Math.max(
				1,
				Math.floor(this.editor.clientHeight / this.getLineHeight()),
			);
		}

		// ---------- 单词边界 ----------
		charClass(ch, big = false) {
			if (/\s/.test(ch)) return "s";
			if (big) return "w";
			return /[\w\u4e00-\u9fff]/u.test(ch) ? "k" : "p";
		}

		buildWordCache() {
			if (!this.wordCacheDirty) return;
			const text = this.editor.value;
			const ws = [],
				we = [],
				bs = [],
				be = [];
			let i = 0;
			while (i < text.length) {
				if (/\s/.test(text[i])) {
					i++;
					continue;
				}
				ws.push(i);
				const cls = this.charClass(text[i]);
				while (
					i < text.length &&
					!/\s/.test(text[i]) &&
					this.charClass(text[i]) === cls
				)
					i++;
				we.push(i - 1);
			}
			i = 0;
			while (i < text.length) {
				if (/\s/.test(text[i])) {
					i++;
					continue;
				}
				bs.push(i);
				while (i < text.length && !/\s/.test(text[i])) i++;
				be.push(i - 1);
			}
			this.wordCache = { ws, we, bs, be };
			this.wordCacheDirty = false;
		}

		nextWordStart(pos, count, big) {
			this.buildWordCache();
			const arr = big ? this.wordCache.bs : this.wordCache.ws;
			let idx = arr.findIndex((p) => p > pos);
			if (idx === -1) return this.editor.value.length;
			return arr[Math.min(idx + count - 1, arr.length - 1)];
		}

		prevWordStart(pos, count, big) {
			this.buildWordCache();
			const arr = big ? this.wordCache.bs : this.wordCache.ws;
			let idx = -1;
			for (let i = arr.length - 1; i >= 0; i--) {
				if (arr[i] < pos) {
					idx = i;
					break;
				}
			}
			if (idx === -1) return 0;
			return arr[Math.max(0, idx - count + 1)];
		}

		nextWordEnd(pos, count, big) {
			this.buildWordCache();
			const arr = big ? this.wordCache.be : this.wordCache.we;
			let idx = arr.findIndex((p) => p > pos);
			if (idx === -1) return Math.max(0, this.editor.value.length - 1);
			return arr[Math.min(idx + count - 1, arr.length - 1)];
		}

		prevWordEnd(pos, count, big) {
			this.buildWordCache();
			const arr = big ? this.wordCache.be : this.wordCache.we;
			let idx = -1;
			for (let i = arr.length - 1; i >= 0; i--) {
				if (arr[i] < pos) {
					idx = i;
					break;
				}
			}
			if (idx === -1) return 0;
			return arr[Math.max(0, idx - count + 1)];
		}

		// ---------- 移动 ----------
		moveHorizontal(delta) {
			this.moveTo(this._cursor + delta);
		}

		moveVertical(lines) {
			const line = this.getLineNumber(this._cursor);
			const col = this.getColumnNumber(this._cursor);
			const target = Math.max(1, Math.min(this.lineCount(), line + lines));
			this.moveTo(this.getPositionFromLineColumn(target, col));
		}

		moveHalfPage(dir) {
			this.moveVertical(
				Math.max(1, Math.floor(this.visibleLineCount() / 2)) * dir,
			);
		}

		moveFullPage(dir) {
			this.moveVertical(Math.max(1, this.visibleLineCount() - 1) * dir);
		}

		moveToLine(lineNumber) {
			this.moveTo(
				this.getLineStartPos(
					Math.max(1, Math.min(lineNumber, this.lineCount())),
				),
			);
		}

		moveToParagraph(dir) {
			const lines = this.editor.value.split("\n");
			let line = this.getLineNumber(this._cursor) - 1;
			let moved = 0;
			if (dir > 0) {
				for (let i = line + 1; i < lines.length; i++) {
					if (lines[i].trim() === "") {
						line = i;
						moved++;
						if (moved >= 1) break;
					}
				}
				if (moved === 0) line = lines.length - 1;
			} else {
				for (let i = line - 1; i >= 0; i--) {
					if (lines[i].trim() === "") {
						line = i;
						moved++;
						if (moved >= 1) break;
					}
				}
				if (moved === 0) line = 0;
			}
			this.moveTo(this.getLineStartPos(line + 1));
		}

		scrollCurrentLine(where) {
			const lh = this.getLineHeight();
			const line = this.getLineNumber(this._cursor);
			const top = (line - 1) * lh;
			const h = this.editor.clientHeight;
			if (where === "center") this.editor.scrollTop = top - h / 2 + lh / 2;
			else if (where === "top") this.editor.scrollTop = top;
			else this.editor.scrollTop = top - h + lh;
			this.updateStatus();
		}

		matchBracket() {
			const text = this.editor.value;
			const pairs = { "(": ")", "[": "]", "{": "}" };
			const rev = { ")": "(", "]": "[", "}": "{" };
			let start = this._cursor;
			let ch = text.charAt(start);
			if (!pairs[ch] && !rev[ch]) {
				for (let i = start + 1; i < text.length; i++) {
					if (pairs[text[i]] || rev[text[i]]) {
						start = i;
						ch = text[i];
						break;
					}
				}
			}
			if (!pairs[ch] && !rev[ch]) return;
			const forward = !!pairs[ch];
			const open = forward ? ch : rev[ch];
			const close = forward ? pairs[ch] : ch;
			let depth = 0;
			if (forward) {
				for (let i = start; i < text.length; i++) {
					if (text[i] === open) depth++;
					else if (text[i] === close) {
						depth--;
						if (depth === 0) {
							this.moveTo(i);
							return;
						}
					}
				}
			} else {
				for (let i = start; i >= 0; i--) {
					if (text[i] === close) depth++;
					else if (text[i] === open) {
						depth--;
						if (depth === 0) {
							this.moveTo(i);
							return;
						}
					}
				}
			}
		}

		incrementNumber(delta) {
			const text = this.editor.value;
			const m = /-?\d+/.exec(text.slice(this._cursor));
			if (!m) {
				this.showMessage("光标下没有数字", true);
				return;
			}
			const start = this._cursor + m.index;
			const end = start + m[0].length;
			const value = parseInt(m[0], 10) + delta;
			this.replaceRange(start, end, String(value));
			this._cursor = start;
			this.renderCursor();
			this.updateStatus();
		}

		// ---------- 寄存器 ----------
		getRegister() {
			const name = this.pendingRegister;
			this.pendingRegister = "";
			if (name && /^[a-zA-Z]$/.test(name)) {
				return (
					this.namedRegisters[name.toLowerCase()] || { text: "", type: "char" }
				);
			}
			return this.register;
		}

		setRegister(text, type, name = this.pendingRegister) {
			this.register = { text, type };
			if (name && /^[a-zA-Z]$/.test(name)) {
				this.namedRegisters[name.toLowerCase()] = { text, type };
			}
			this.pendingRegister = "";
		}

		// ---------- 系统剪贴板 ----------
		_getClipboard() {
			if (this.win && this.win.navigator && this.win.navigator.clipboard)
				return this.win.navigator.clipboard;
			if (typeof navigator !== "undefined" && navigator.clipboard)
				return navigator.clipboard;
			return null;
		}

		readClipboardText() {
			const clip = this._getClipboard();
			if (!clip || typeof clip.readText !== "function") {
				this.showMessage("当前浏览器不支持读取系统剪贴板", true);
				return Promise.resolve(null);
			}
			try {
				return Promise.resolve(clip.readText())
					.then((text) => (typeof text === "string" ? text : ""))
					.catch(() => {
						this.showMessage("读取系统剪贴板失败", true);
						return null;
					});
			} catch (e) {
				this.showMessage("读取系统剪贴板失败", true);
				return Promise.resolve(null);
			}
		}

		writeClipboardText(text) {
			const clip = this._getClipboard();
			if (clip && typeof clip.writeText === "function") {
				try {
					return Promise.resolve(clip.writeText(text))
						.then(() => true)
						.catch(() => this._legacyCopy(text));
				} catch (e) {
					return Promise.resolve(this._legacyCopy(text));
				}
			}
			return Promise.resolve(this._legacyCopy(text));
		}

		_legacyCopy(text) {
			const doc = this.doc || (typeof document !== "undefined" ? document : null);
			if (!doc || typeof doc.execCommand !== "function") return false;
			const active = doc.activeElement;
			const tmp = doc.createElement("textarea");
			tmp.value = text;
			tmp.setAttribute("readonly", "");
			tmp.style.position = "fixed";
			tmp.style.top = "-9999px";
			(doc.body || doc.documentElement).appendChild(tmp);
			tmp.select();
			let ok = false;
			try {
				ok = doc.execCommand("copy");
			} catch (e) {
				ok = false;
			}
			tmp.remove();
			if (active && typeof active.focus === "function") active.focus();
			this.renderCursor();
			return ok;
		}

		_yankToClipboard(start, end) {
			if (end <= start) return;
			const text = this.editor.value.slice(start, end);
			this.writeClipboardText(text).then((ok) => {
				this.showMessage(
					ok ? `已复制到系统剪贴板 ${text.length} 个字符` : "复制到系统剪贴板失败",
					!ok,
				);
			});
		}

		_pasteClipboardAtCursor(after) {
			this.readClipboardText().then((text) => {
				if (text === null || text === "") return;
				const type = /[\r\n]/.test(text) ? "line" : "char";
				this.put(after, { text, type });
			});
		}

		// ---------- 撤销历史 ----------
		markTextChanged(record = true) {
			this.lineOffsetsDirty = true;
			this.wordCacheDirty = true;
			this.isModified = this.editor.value !== this.savedContent;
			this.updateTitle();
			if (record) this.saveToHistory();
		}

		saveToHistory() {
			const content = this.editor.value;
			if (this.historyIndex < this.history.length - 1) {
				this.history = this.history.slice(0, this.historyIndex + 1);
			}
			this.history.push(content);
			this.historyIndex++;
			if (this.history.length > this.maxHistorySize) {
				this.history.shift();
				this.historyIndex--;
			}
		}

		restoreHistory(index) {
			this.historyIndex = Math.max(0, Math.min(index, this.history.length - 1));
			this.editor.value = this.history[this.historyIndex];
			this._cursor = Math.min(this._cursor, this.editor.value.length);
			this.lineOffsetsDirty = true;
			this.wordCacheDirty = true;
			this.isModified = this.editor.value !== this.savedContent;
			this.updateTitle();
			this.renderCursor();
			this.updateStatus();
		}

		undo() {
			if (this.historyIndex <= 0) {
				this.showMessage("已经是最新状态");
				return;
			}
			this.restoreHistory(this.historyIndex - 1);
		}

		redo() {
			if (this.historyIndex >= this.history.length - 1) {
				this.showMessage("没有可重做的更改");
				return;
			}
			this.restoreHistory(this.historyIndex + 1);
		}

		// ---------- 文本变更操作 ----------
		replaceRange(start, end, newText) {
			const text = this.editor.value;
			this.editor.value = text.slice(0, start) + newText + text.slice(end);
			this._cursor = Math.min(start + newText.length, this.editor.value.length);
			this.markTextChanged(false);
			this.renderCursor();
			this.ensureVisible(this._cursor);
			this.updateStatus();
		}

		rangeBetween(a, b) {
			return { start: Math.min(a, b), end: Math.max(a, b), type: "char" };
		}

		getLineMotionRange(count) {
			const line = this.getLineNumber(this._cursor);
			let end = this.getLineStartPos(line + count);
			if (end === -1) end = this.editor.value.length;
			return { start: this.getLineStartPos(line), end, type: "line" };
		}

		getMotionRange(key, count) {
			const cur = this._cursor;
			const len = this.editor.value.length;
			const line = this.getLineNumber(cur);
			switch (key) {
				case "h":
					return { start: Math.max(0, cur - count), end: cur, type: "char" };
				case "l":
				case " ":
					return { start: cur, end: Math.min(len, cur + count), type: "char" };
				case "0":
				case "ga":
					return { start: this.getLineStartPos(line), end: cur, type: "char" };
				case "^":
					return this.rangeBetween(this.getLineStartNonBlank(line), cur);
				case "$":
				case "gs":
					return {
						start: cur,
						end: Math.max(cur, this.getLineEndExclusive(line)),
						type: "char",
					};
				case "g_":
					return this.rangeBetween(this.getLineEndNonBlank(line), cur);
				case "w": {
					// 算子范围不跨行：下一个词在下一行时只删到本行行尾（不含换行符）
					const next = this.nextWordStart(cur, count, false);
					return this.rangeBetween(
						cur,
						Math.min(next, this.getLineEndExclusive(line)),
					);
				}
				case "W": {
					const next = this.nextWordStart(cur, count, true);
					return this.rangeBetween(
						cur,
						Math.min(next, this.getLineEndExclusive(line)),
					);
				}
				case "b":
					return this.rangeBetween(cur, this.prevWordStart(cur, count, false));
				case "B":
					return this.rangeBetween(cur, this.prevWordStart(cur, count, true));
				case "e":
					return this.rangeBetween(
						cur,
						Math.min(len, this.nextWordEnd(cur, count, false) + 1),
					);
				case "E":
					return this.rangeBetween(
						cur,
						Math.min(len, this.nextWordEnd(cur, count, true) + 1),
					);
				case "j":
					return this.rangeBetween(
						cur,
						this.getPositionFromLineColumn(
							Math.min(this.lineCount(), line + count),
							this.getColumnNumber(cur),
						),
					);
				case "k":
					return this.rangeBetween(
						cur,
						this.getPositionFromLineColumn(
							Math.max(1, line - count),
							this.getColumnNumber(cur),
						),
					);
				case "G":
				case "gd":
					return this.rangeBetween(
						cur,
						this.getLineStartPos(count === 1 ? this.lineCount() : count),
					);
				case "gg":
					return this.rangeBetween(cur, this.getLineStartPos(count));
				case "{":
					return this.rangeBetween(cur, this.paragraphPos(-count));
				case "}":
					return this.rangeBetween(cur, this.paragraphPos(count));
				default:
					return { start: cur, end: cur, type: "char" };
			}
		}

		paragraphPos(dir) {
			const lines = this.editor.value.split("\n");
			let line = this.getLineNumber(this._cursor) - 1;
			let moved = 0;
			if (dir > 0) {
				for (let i = line + 1; i < lines.length; i++) {
					if (lines[i].trim() === "") {
						line = i;
						moved++;
						if (moved >= dir) break;
					}
				}
				if (moved === 0) line = lines.length - 1;
			} else {
				for (let i = line - 1; i >= 0; i--) {
					if (lines[i].trim() === "") {
						line = i;
						moved++;
						if (moved >= -dir) break;
					}
				}
				if (moved === 0) line = 0;
			}
			return this.getLineStartPos(line + 1);
		}

		applyOperator(op, range, clear, recordRepeat = true) {
			let { start, end, type } = range;
			// clear() 会清空 pendingRegister；先保存具名寄存器，供 y/d/c 使用
			const registerName = this.pendingRegister;
			clear();
			if (end <= start) return;
			const text = this.editor.value;
			const seg = text.slice(start, end);
			if (op === "y") {
				this.setRegister(seg, type, registerName);
				this._cursor = type === "line" ? start : start;
				this.renderCursor();
				this.showMessage(`已复制 ${seg.length} 个字符`);
				return;
			}
			if (op === "d" || op === "c") {
				this.setRegister(seg, type, registerName);
				this.editor.value = text.slice(0, start) + text.slice(end);
				this._cursor = Math.min(start, this.editor.value.length);
				this.markTextChanged(false);
				this.saveToHistory();
				this.renderCursor();
				this.ensureVisible(this._cursor);
				this.updateStatus();
				if (op === "c") {
					this.insertStartContent = this.editor.value;
					this.setMode("insert");
				}
				if (recordRepeat)
					this.repeatable = () =>
						this.applyOperator(op, range, () => {}, false);
				return;
			}
			if (op === ">" || op === "<") {
				const sl = this.getLineNumber(start);
				const el = this.getLineNumber(Math.max(start, end - 1));
				this.indentLines(sl, el, op === ">" ? 1 : -1);
				if (recordRepeat)
					this.repeatable = () =>
						this.applyOperator(op, range, () => {}, false);
			}
		}

		wordTextObject(kind, big) {
			this.buildWordCache();
			const cache = this.wordCache;
			const starts = big ? cache.bs : cache.ws;
			const ends = big ? cache.be : cache.we;
			const text = this.editor.value;
			let idx = -1;
			for (let i = 0; i < starts.length; i++) {
				if (this._cursor >= starts[i] && this._cursor <= ends[i]) {
					idx = i;
					break;
				}
			}
			if (idx === -1) idx = starts.findIndex((p) => p > this._cursor);
			if (idx === -1)
				return { start: this._cursor, end: this._cursor, type: "char" };
			let start = starts[idx];
			let end = ends[idx] + 1;
			if (kind === "a") {
				// 只包含同一行内的空格/制表符；\n、\r 属于行分隔符，不能并入 aw 范围
				while (end < text.length && /[ \t]/.test(text.charAt(end))) end++;
				if (start > 0 && /[ \t]/.test(text.charAt(start - 1))) {
					while (start > 0 && /[ \t]/.test(text.charAt(start - 1))) start--;
				}
			}
			return { start, end, type: "char" };
		}

		indentLines(startLine, endLine, dir) {
			const start = this.getLineStartPos(startLine);
			let end = this.getLineStartPos(endLine + 1);
			if (end === -1) end = this.editor.value.length;
			const block = this.editor.value.slice(start, end);
			const lines = block.split("\n");
			const step = "    ";
			for (let i = 0; i < lines.length; i++) {
				if (dir > 0) lines[i] = step + lines[i];
				else lines[i] = lines[i].replace(/^( {1,4}|\t)/, "");
			}
			this.replaceRange(start, end, lines.join("\n"));
			this._cursor = this.getLineStartPos(startLine);
			this.markTextChanged(false);
			this.saveToHistory();
			this.renderCursor();
			this.updateStatus();
		}

		deleteLines(count, yankOnly = false) {
			const line = this.getLineNumber(this._cursor);
			const total = this.lineCount();
			count = Math.max(1, Math.min(count, total - line + 1));
			const start = this.getLineStartPos(line);
			const next = this.getLineStartPos(line + count);
			const end = next === -1 ? this.editor.value.length : next;
			const text = this.editor.value;
			const deleted = text.slice(start, end);
			this.setRegister(deleted, "line");
			if (yankOnly) {
				this._cursor = start;
				this.renderCursor();
				this.showMessage(`已复制 ${count} 行`);
				return;
			}
			this.editor.value = text.slice(0, start) + text.slice(end);
			this._cursor = Math.min(start, this.editor.value.length);
			if (
				this._cursor === this.editor.value.length &&
				this._cursor > 0 &&
				this.editor.value.endsWith("\n")
			) {
				this._cursor = this.getLineStartPos(this.lineCount());
			}
			this.markTextChanged(false);
			this.saveToHistory();
			this.renderCursor();
			this.ensureVisible(this._cursor);
			this.updateStatus();
		}

		changeLines(count) {
			this.deleteLines(count);
			this.insertStartContent = this.editor.value;
			this.setMode("insert");
		}

		put(after, source) {
			const reg = source || this.getRegister();
			if (!reg.text) return;
			const text = this.editor.value;
			if (reg.type === "line") {
				const line = this.getLineNumber(this._cursor);
				let pos;
				if (after) {
					const end = this.getLineEndPos(line);
					pos = end + 1 <= text.length ? end + 1 : text.length;
				} else {
					pos = this.getLineStartPos(line);
				}
				let ins = reg.text;
				if (after && pos > 0 && text.charAt(pos - 1) !== "\n") ins = "\n" + ins;
				if (!after && !ins.endsWith("\n") && pos < text.length) ins += "\n";
				this.replaceRange(pos, pos, ins);
				this._cursor = after ? pos + (ins.startsWith("\n") ? 1 : 0) : pos;
			} else {
				const pos = after
					? Math.min(this._cursor + 1, text.length)
					: this._cursor;
				this.replaceRange(pos, pos, reg.text);
				this._cursor = pos + reg.text.length - 1;
			}
			this.markTextChanged(false);
			this.saveToHistory();
			this.renderCursor();
			this.updateStatus();
		}

		joinLines(count) {
			const line = this.getLineNumber(this._cursor);
			const start = this.getLineStartPos(line);
			let end = this.getLineStartPos(line + count);
			if (end === -1) end = this.editor.value.length;
			const parts = this.editor.value.slice(start, end).split("\n");
			if (parts.length < 2) return;
			let joined = parts[0];
			for (let i = 1; i < parts.length; i++)
				joined += " " + parts[i].replace(/^[ \t]+/, "");
			this.replaceRange(start, end, joined);
			this._cursor = start + parts[0].length + 1;
			this.markTextChanged(false);
			this.saveToHistory();
			this.renderCursor();
			this.updateStatus();
		}

		changeCase(start, end, kind) {
			const seg = this.editor.value.slice(start, end);
			let out = seg;
			if (kind === "upper") out = seg.toUpperCase();
			else if (kind === "lower") out = seg.toLowerCase();
			else
				out = seg.replace(/[a-zA-Z]/g, (ch) =>
					ch === ch.toUpperCase() ? ch.toLowerCase() : ch.toUpperCase(),
				);
			this.replaceRange(start, end, out);
			this.markTextChanged(false);
			this.saveToHistory();
			this._cursor = start;
			this.renderCursor();
			this.updateStatus();
		}

		replaceChar(ch, count) {
			const pos = this._cursor;
			const end = Math.min(this.editor.value.length, pos + count);
			if (end > pos) {
				this.replaceRange(pos, end, ch.repeat(end - pos));
				this._cursor = end - 1;
				this.markTextChanged(false);
				this.saveToHistory();
				this.renderCursor();
				this.updateStatus();
			}
		}

		// ---------- 插入/替换模式 ----------
		beginInsert(kind = "i") {
			this.insertStartContent = this.editor.value;
			const len = this.editor.value.length;
			if (kind === "a") this._cursor = Math.min(this._cursor + 1, len);
			else if (kind === "A")
				this._cursor = this.getLineEndPos(this.getLineNumber(this._cursor));
			else if (kind === "I")
				this._cursor = this.getLineStartNonBlank(
					this.getLineNumber(this._cursor),
				);
			this.setMode("insert");
			this.editor.focus();
		}

		openLine(above) {
			this.insertStartContent = this.editor.value;
			const line = this.getLineNumber(this._cursor);
			const pos = above
				? this.getLineStartPos(line)
				: this.getLineEndPos(line) + 1;
			this.replaceRange(pos, pos, "\n");
			// 插入的 \n 本身就是新空行的行尾；光标应停在该行行首（pos），
			// 而不是 pos + 1（那是原下一行 / 原当前行的行首）
			this._cursor = pos;
			this.ensureVisible(this._cursor);
			this.setMode("insert");
			this.editor.focus();
		}

		beginReplace() {
			this.insertStartContent = this.editor.value;
			this.setMode("replace");
			this.editor.focus();
		}

		exitInsert() {
			this._cursor = this.editor.selectionStart;
			if (this.editor.value !== this.insertStartContent) {
				this.markTextChanged(false);
				this.saveToHistory();
			}
			this.setMode("normal");
			this.editor.focus();
		}

		handleInsertKey(e) {
			if (e.key === "Escape" || (e.ctrlKey && e.key === "[")) {
				e.preventDefault();
				this.exitInsert();
				return;
			}
			if (e.ctrlKey && e.key.toLowerCase() === "d") {
				e.preventDefault();
				const start = this.editor.selectionStart;
				const lineStart = this.editor.value.lastIndexOf("\n", start - 1) + 1;
				if (this.editor.value.slice(lineStart, start).startsWith("    ")) {
					this.editor.value =
						this.editor.value.slice(0, lineStart) +
						this.editor.value.slice(lineStart + 4);
					this._cursor = start - 4;
				} else if (this.editor.value.charAt(lineStart) === "\t") {
					this.editor.value =
						this.editor.value.slice(0, lineStart) +
						this.editor.value.slice(lineStart + 1);
					this._cursor = start - 1;
				}
				this.markTextChanged(false);
				this.renderCursor();
				this.updateStatus();
				return;
			}
		}

		handleReplaceKey(e) {
			if (e.key === "Escape" || (e.ctrlKey && e.key === "[")) {
				e.preventDefault();
				this.exitInsert();
				return;
			}
			if (e.key === "Backspace") {
				e.preventDefault();
				if (this._cursor > 0) this.moveTo(this._cursor - 1);
				return;
			}
			if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
				e.preventDefault();
				const text = this.editor.value;
				const pos = this._cursor;
				if (pos < text.length) {
					this.editor.value = text.slice(0, pos) + e.key + text.slice(pos + 1);
					this._cursor = pos + 1;
				} else {
					this.editor.value = text + e.key;
					this._cursor = pos + 1;
				}
				this.markTextChanged(false);
				this.renderCursor();
				this.updateStatus();
			}
		}

		// ---------- 可视模式 ----------
		startVisual(mode) {
			this.anchor = this._cursor;
			this.lastVisual = { start: this._cursor, end: this._cursor, mode };
			this.setMode(mode);
		}

		exitVisual() {
			this.lastVisual = {
				start: Math.min(this.anchor, this._cursor),
				end: Math.max(this.anchor, this._cursor),
				mode: this.mode,
			};
			this.setMode("normal");
		}

		getVisualRange() {
			let s = Math.min(this.anchor, this._cursor);
			let e = Math.max(this.anchor, this._cursor);
			const mode = this.mode;
			let type = "char";
			if (mode === "vline") {
				const sl = this.getLineNumber(s);
				const el = this.getLineNumber(e);
				s = this.getLineStartPos(sl);
				const nx = this.getLineStartPos(el + 1);
				e = nx === -1 ? this.editor.value.length : nx;
				type = "line";
			} else if (e < this.editor.value.length) {
				e++;
			}
			if (e <= s) return null;
			return { start: s, end: e, type, mode };
		}

		visualOperate(op, externalText) {
			const range = this.getVisualRange();
			if (!range) {
				this.exitVisual();
				return;
			}
			const { start: s, end: e, type, mode } = range;
			const text = this.editor.value;
			const seg = text.slice(s, e);
			// 可视 p 要先读取待粘贴寄存器，再把被替换的选写入寄存器
			const sourceRegister =
				op === "p" && externalText === undefined ? this.getRegister() : null;
			if (externalText === undefined) this.setRegister(seg, type);
			this.lastVisual = { start: s, end: e, mode };
			if (op === "y") {
				this.showMessage(`已复制 ${seg.length} 个字符`);
				this.setMode("normal");
				return;
			}
			if (op === "d" || op === "c") {
				this.editor.value = text.slice(0, s) + text.slice(e);
				this._cursor = Math.min(s, this.editor.value.length);
				this.markTextChanged(false);
				this.saveToHistory();
				this.repeatable = () => {
					const t = this.editor.value;
					this.editor.value = t.slice(0, s) + t.slice(e);
					this._cursor = Math.min(s, this.editor.value.length);
					this.markTextChanged(false);
					this.saveToHistory();
					this.renderCursor();
					this.updateStatus();
				};
				if (op === "c") {
					this.insertStartContent = this.editor.value;
					this.setMode("insert");
				} else this.setMode("normal");
				return;
			}
			if (op === "p") {
				const ins = sourceRegister ? sourceRegister.text : externalText;
				this.editor.value = text.slice(0, s) + ins + text.slice(e);
				this._cursor = s + ins.length;
				this.markTextChanged(false);
				this.saveToHistory();
				this.setMode("normal");
				return;
			}
			if (op === "~" || op === "u" || op === "U") {
				this.changeCase(
					s,
					e,
					op === "~" ? "toggle" : op === "u" ? "lower" : "upper",
				);
				this.setMode("normal");
				return;
			}
			if (op === ">" || op === "<") {
				const sl = this.getLineNumber(s);
				const el = this.getLineNumber(Math.max(s, e - 1));
				this.setMode("normal");
				this.indentLines(sl, el, op === ">" ? 1 : -1);
			}
		}

		clipboardYankVisual() {
			const range = this.getVisualRange();
			if (!range) {
				this.exitVisual();
				return;
			}
			const text = this.editor.value.slice(range.start, range.end);
			this.lastVisual = {
				start: range.start,
				end: range.end,
				mode: range.mode,
			};
			const pending = this.writeClipboardText(text);
			this.setMode("normal");
			pending.then((ok) => {
				this.showMessage(
					ok ? `已复制到系统剪贴板 ${text.length} 个字符` : "复制到系统剪贴板失败",
					!ok,
				);
			});
		}

		clipboardPasteVisual() {
			const range = this.getVisualRange();
			if (!range) {
				this.exitVisual();
				return;
			}
			const { start, end } = range;
			const pending = this.readClipboardText();
			this.setMode("normal");
			pending.then((text) => {
				if (text === null || text === "") return;
				const value = this.editor.value;
				this.editor.value = value.slice(0, start) + text + value.slice(end);
				this._cursor = start + text.length;
				this.markTextChanged(false);
				this.saveToHistory();
				this.renderCursor();
				this.updateStatus();
			});
		}

		handleVisualKey(e) {
			e.preventDefault();
			const key = this._pendingKey(e);
			const n = this.getCount();
			const clear = () => this.clearStates();

			if (key === "Escape" || (e.ctrlKey && e.key === "[")) {
				this.exitVisual();
				return;
			}
			if (e.ctrlKey) {
				const k = key.toLowerCase();
				if (k === "v") {
					this.setMode("vblock");
					return;
				}
				if (k === "d") {
					this.moveHalfPage(1);
					this.renderCursor();
					return;
				}
				if (k === "u") {
					this.moveHalfPage(-1);
					this.renderCursor();
					return;
				}
				return;
			}
			if (key >= "0" && key <= "9") {
				if (key === "0" && this.count === "") {
					this.moveTo(this.getLineStartPos(this.getLineNumber(this._cursor)));
					this.renderCursor();
					return;
				}
				this.count += key;
				this.updateStatus();
				return;
			}
			if (
				this.pending === "f" ||
				this.pending === "F" ||
				this.pending === "t" ||
				this.pending === "T"
			) {
				const p = this.pending;
				this.pending = "";
				this.findChar(
					key,
					p === "f" || p === "t" ? 1 : -1,
					p === "t" || p === "T",
					n,
				);
				this.renderCursor();
				clear();
				return;
			}
			if (this.pending === "g") {
				this.pending = "";
				const line = this.getLineNumber(this._cursor);
				if (key === "g") this.moveToLine(n);
				else if (key === "G") this.moveToLine(this.lineCount());
				else if (key === "a") this.moveTo(this.getLineStartPos(line));
				else if (key === "s") this.moveTo(this.getLineLastCharPos(line));
				else if (key === "_") this.moveTo(this.getLineLastNonBlankPos(line));
				else if (key === "^") this.moveTo(this.getLineStartNonBlank(line));
				else if (key === "$") this.moveTo(this.getLineLastCharPos(line));
				else if (key === "e")
					this.moveTo(this.prevWordEnd(this._cursor, n, false));
				else if (key === "E")
					this.moveTo(this.prevWordEnd(this._cursor, n, true));
				this.renderCursor();
				clear();
				return;
			}
			if (this.pending === " ") {
				this.pending = "";
				if (key === "y") this.clipboardYankVisual();
				else if (key === "p") this.clipboardPasteVisual();
				clear();
				return;
			}

			switch (key) {
				case "h":
				case "ArrowLeft":
					this.moveHorizontal(-n);
					break;
				case "l":
				case "ArrowRight":
					this.moveHorizontal(n);
					break;
				case "k":
				case "ArrowUp":
					this.moveVertical(-n);
					break;
				case "j":
				case "ArrowDown":
					this.moveVertical(n);
					break;
				case "w":
					this.moveTo(this.nextWordStart(this._cursor, n, false));
					break;
				case "W":
					this.moveTo(this.nextWordStart(this._cursor, n, true));
					break;
				case "b":
					this.moveTo(this.prevWordStart(this._cursor, n, false));
					break;
				case "B":
					this.moveTo(this.prevWordStart(this._cursor, n, true));
					break;
				case "e":
					this.moveTo(this.nextWordEnd(this._cursor, n, false));
					break;
				case "E":
					this.moveTo(this.nextWordEnd(this._cursor, n, true));
					break;
				case "0":
					this.moveTo(this.getLineStartPos(this.getLineNumber(this._cursor)));
					break;
				case "^":
					this.moveTo(
						this.getLineStartNonBlank(this.getLineNumber(this._cursor)),
					);
					break;
				case "$":
					this.moveTo(
						this.getLineLastCharPos(this.getLineNumber(this._cursor)),
					);
					break;
				case "G":
					this.moveToLine(n === 1 ? this.lineCount() : n);
					break;
				case "g":
					this.pending = "g";
					this.updateStatus();
					return;
				case "f":
				case "F":
				case "t":
				case "T":
					this.pending = key;
					this.updateStatus();
					return;
				case " ":
					this.pending = " ";
					this.updateStatus();
					return;
				case "o": {
					const a = this.anchor;
					this.anchor = this._cursor;
					this._cursor = a;
					break;
				}
				case "v":
					this.setMode("visual");
					return;
				case "V":
					this.setMode("vline");
					return;
				case "d":
				case "x":
					this.visualOperate("d");
					return;
				case "c":
					this.visualOperate("c");
					return;
				case "y":
				case "Y":
					this.visualOperate("y");
					return;
				case "p":
					this.visualOperate("p");
					return;
				case "~":
					this.visualOperate("~");
					return;
				case "u":
					this.visualOperate("u");
					return;
				case "U":
					this.visualOperate("U");
					return;
				case ">":
					this.visualOperate(">");
					return;
				case "<":
					this.visualOperate("<");
					return;
				default:
					clear();
					return;
			}
			this.renderCursor();
			this.ensureVisible(this._cursor);
			clear();
		}

		// ---------- 查找 ----------
		search(pattern, dir) {
			if (!pattern) {
				this.showMessage("未输入搜索模式", true);
				return;
			}
			this.searchPattern = pattern;
			this.searchDir = dir;
			const ignoreCase = /^\\c/.test(pattern);
			const body = pattern.replace(/^\\c/, "");
			let re;
			try {
				re = new RegExp(body, ignoreCase ? "gi" : "g");
			} catch (err) {
				this.showMessage("无效的搜索模式: " + err.message, true);
				return;
			}
			const text = this.editor.value;
			const matches = [];
			let m;
			while ((m = re.exec(text)) !== null) {
				matches.push(m.index);
				if (m[0].length === 0) re.lastIndex++;
				if (matches.length > 100000) break;
			}
			if (matches.length === 0) {
				this.showMessage("找不到匹配: " + pattern, true);
				return;
			}
			let target = -1;
			if (dir > 0) target = matches.find((p) => p > this._cursor);
			else {
				const before = matches.filter((p) => p < this._cursor);
				target = before.length ? before[before.length - 1] : -1;
			}
			if (target === -1)
				target = dir > 0 ? matches[0] : matches[matches.length - 1];
			this.moveTo(target);
			this.showMessage("已找到匹配");
		}

		repeatSearch(reverse) {
			if (!this.searchPattern) {
				this.showMessage("没有可重复的搜索", true);
				return;
			}
			this.search(
				this.searchPattern,
				reverse ? -this.searchDir : this.searchDir,
			);
		}

		findChar(ch, dir, till, count) {
			const text = this.editor.value;
			let idx = this._cursor;
			for (let n = 0; n < count; n++) {
				let found = -1;
				if (dir > 0) {
					for (let i = idx + 1; i < text.length; i++) {
						if (text[i] === ch) {
							found = i;
							break;
						}
					}
				} else {
					for (let i = idx - 1; i >= 0; i--) {
						if (text[i] === ch) {
							found = i;
							break;
						}
					}
				}
				if (found === -1) {
					this.showMessage("找不到字符: " + ch, true);
					return;
				}
				idx = found;
			}
			let target = idx;
			if (till)
				target =
					dir > 0 ? Math.max(0, idx - 1) : Math.min(text.length, idx + 1);
			this.moveTo(target);
			this.lastFind = { ch, dir, till, count };
		}

		repeatFindChar(forward) {
			if (!this.lastFind) {
				this.showMessage("没有可重复的 f/F/t/T", true);
				return;
			}
			const f = this.lastFind;
			this.findChar(f.ch, forward ? f.dir : -f.dir, f.till, f.count);
		}

		searchWord(forward) {
			const text = this.editor.value;
			const cur = this._cursor;
			if (cur >= text.length) return;
			const cls = this.charClass(text[cur]);
			if (cls === "s") {
				this.showMessage("光标下不是单词", true);
				return;
			}
			let start = cur;
			let end = cur + 1;
			while (start > 0 && this.charClass(text[start - 1]) === cls) start--;
			while (end < text.length && this.charClass(text[end]) === cls) end++;
			const word = text
				.slice(start, end)
				.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
			this.search("\\b" + word + "\\b", forward ? 1 : -1);
		}

		// ---------- 命令行 ----------
		openCommandLine(kind) {
			this.cmdKind = kind;
			this.commandPrefixEl.textContent = kind;
			this.commandInput.value = "";
			this.commandLine.classList.add("vimmod-active");
			this.statusBar.classList.add("vimmod-hidden");
			this.mode = "command";
			this.statusMode.textContent = "命令行模式";
			this.commandInput.focus();
		}

		closeCommandLine() {
			this.commandLine.classList.remove("vimmod-active");
			this.statusBar.classList.remove("vimmod-hidden");
			this.setMode("normal");
			this.editor.focus();
		}

		handleCommandKey(e) {
			if (e.key === "Enter") {
				e.preventDefault();
				const value = this.commandInput.value;
				this.cmdHistory.push(value);
				this.cmdHistoryIndex = this.cmdHistory.length;
				this.closeCommandLine();
				if (this.cmdKind === "/" || this.cmdKind === "?") {
					this.search(value, this.cmdKind === "/" ? 1 : -1);
				} else {
					this.executeExCommand(value);
				}
				return;
			}
			if (e.key === "Escape" || (e.ctrlKey && e.key.toLowerCase() === "c")) {
				e.preventDefault();
				this.closeCommandLine();
				this.showMessage("已取消");
				return;
			}
			if (e.key === "ArrowUp") {
				e.preventDefault();
				if (this.cmdHistoryIndex > 0) {
					this.cmdHistoryIndex--;
					this.commandInput.value = this.cmdHistory[this.cmdHistoryIndex] || "";
				}
				return;
			}
			if (e.key === "ArrowDown") {
				e.preventDefault();
				if (this.cmdHistoryIndex < this.cmdHistory.length - 1) {
					this.cmdHistoryIndex++;
					this.commandInput.value = this.cmdHistory[this.cmdHistoryIndex] || "";
				} else {
					this.cmdHistoryIndex = this.cmdHistory.length;
					this.commandInput.value = "";
				}
			}
		}

		executeExCommand(raw) {
			const cmd = raw.trim();
			if (!cmd) return;
			if (/^\d+$/.test(cmd)) {
				this.moveToLine(parseInt(cmd, 10));
				return;
			}
			if (/^(h|help)$/.test(cmd)) {
				this.showHelp();
				return;
			}
			const qm = cmd.match(/^q(!)?$/);
			if (qm) {
				this.quit(!!qm[1]);
				return;
			}
			if (/^(wq|x|exit)$/.test(cmd)) {
				if (this.writeFile(this.filePath, false)) this.quit(false);
				return;
			}

			let m = cmd.match(/^(w|write)(!?)(?:\s+(.*))?$/);
			if (m) {
				this.writeFile(m[3] ? m[3].trim() : this.filePath, !!m[2]);
				return;
			}

			m = cmd.match(/^(sav|saveas)(!?)\s+(.+)$/);
			if (m) {
				this.saveAs(m[3].trim(), !!m[2]);
				return;
			}

			m = cmd.match(/^(e|edit)(!?)(?:\s+(.*))?$/);
			if (m) {
				if (!m[3] || !m[3].trim()) this.openFileDialog();
				else this.openFileByName(m[3].trim(), !!m[2]);
				return;
			}

			m = cmd.match(/^(enew|ene)(!?)$/);
			if (m) {
				this.newBuffer(!!m[2]);
				return;
			}

			m = cmd.match(/^((?:%|\d+(?:,\d+)?|\.)?)s\/(.*)$/);
			if (m) {
				const rest = m[2];
				const findUnescapedSlash = (str, from) => {
					for (let i = from; i >= 0; i--) {
						if (str[i] === "/" && str[i - 1] !== "\\") return i;
					}
					return -1;
				};
				const last = findUnescapedSlash(rest, rest.length - 1);
				if (last > 0) {
					const flags = rest.slice(last + 1);
					const before = rest.slice(0, last);
					const prev = findUnescapedSlash(before, before.length - 1);
					if (prev > 0) {
						const pattern = before.slice(0, prev).replace(/\\\//g, "/");
						const replacement = before.slice(prev + 1).replace(/\\\//g, "/");
						this.substitute(m[1], pattern, replacement, flags);
						return;
					}
				}
				this.showMessage("替换命令格式错误，应为 :[范围]s/模式/替换/[g]", true);
				return;
			}

			m = cmd.match(/^set(?:\s+(.+))?$/);
			if (m) {
				if (!m[1])
					this.showMessage("guifont=Consolas:h16, laststatus, nolaststatus");
				else this.applySetOption(m[1].trim());
				return;
			}

			this.showMessage("E492: 不是编辑器命令: " + cmd, true);
		}

		substitute(rangeSpec, pattern, replacement, flags) {
			let startLine, endLine;
			if (rangeSpec === "%") {
				startLine = 1;
				endLine = this.lineCount();
			} else if (/^\d+$/.test(rangeSpec)) {
				startLine = endLine = parseInt(rangeSpec, 10);
			} else if (/^\d+,\d+$/.test(rangeSpec)) {
				const parts = rangeSpec.split(",").map(Number);
				startLine = parts[0];
				endLine = parts[1];
			} else {
				startLine = endLine = this.getLineNumber(this._cursor);
			}
			startLine = Math.max(1, Math.min(startLine, this.lineCount()));
			endLine = Math.max(startLine, Math.min(endLine, this.lineCount()));
			let re;
			try {
				re = new RegExp(pattern, flags.includes("i") ? "gi" : "g");
			} catch (err) {
				this.showMessage("无效的替换模式: " + err.message, true);
				return;
			}
			const start = this.getLineStartPos(startLine);
			let end = this.getLineStartPos(endLine + 1);
			if (end === -1) end = this.editor.value.length;
			const block = this.editor.value.slice(start, end);
			const matches = block.match(re);
			if (!matches || matches.length === 0) {
				this.showMessage("找不到匹配: " + pattern, true);
				return;
			}
			const count = matches.length;
			const newBlock = block.replace(re, () => replacement);
			this.editor.value =
				this.editor.value.slice(0, start) +
				newBlock +
				this.editor.value.slice(end);
			this._cursor = Math.min(start, this.editor.value.length);
			this.markTextChanged(false);
			this.saveToHistory();
			this.renderCursor();
			this.updateStatus();
			this.showMessage(`已在 ${count} 处替换`);
		}

		applySetOption(arg) {
			if (arg === "laststatus") {
				this.statusBarVisible = true;
				this.statusBar.classList.remove("vimmod-hidden");
				this.saveSettings();
			} else if (arg === "nolaststatus") {
				this.statusBarVisible = false;
				this.statusBar.classList.add("vimmod-hidden");
				this.saveSettings();
			} else {
				let m = arg.match(/^guifont=(\S+):h(\d+)$/i);
				if (!m) m = arg.match(/^gf=(\S+):h(\d+)$/i);
				if (m) {
					this.fontFamily = m[1];
					this.fontSize = parseInt(m[2], 10);
					this.applyFont();
					this.saveSettings();
					this.showMessage(`字体: ${this.fontFamily} ${this.fontSize}px`);
					return;
				}
				this.showMessage("E518: 未知选项: " + arg, true);
			}
		}

		showHelp() {
			const text = [
				"普通模式: h j k l w b e 0 ^ $ gg G f F t T ; , i a I A o O v V Ctrl-v d y c p P x X u Ctrl-r / ? n N . :",
				"插入模式: Esc 返回；Ctrl-d 减少缩进",
				"命令行: :w :w 文件名 :e :enew :q :q! :wq :x :s/旧/新/g :%s/旧/新/g :set guifont=Consolas:h16 :help",
			].join("\n");
			this.win.alert(text);
		}

		// ---------- 文件操作 ----------
		confirmDiscard() {
			return !this.isModified || this.win.confirm("更改尚未保存，确定放弃吗？");
		}

		newBuffer(force = false) {
			if (!force && !this.confirmDiscard()) return;
			this.editor.value = "";
			this.savedContent = "";
			this.fileName = "无标题";
			this.filePath = null;
			this.isModified = false;
			this.history = [];
			this.historyIndex = -1;
			this.saveToHistory();
			this._cursor = 0;
			this.setMode("normal");
			this.updateTitle();
			this.updateStatus();
			this.showMessage("已新建空缓冲区");
		}

		openFileDialog() {
			if (!this.confirmDiscard()) return;
			this.fileInput.click();
		}

		openFileByName(name, force) {
			if (!force && !this.confirmDiscard()) return;
			this.showMessage(
				"浏览器安全限制：无法按路径直接打开，已打开文件选择器",
				true,
			);
			this.fileInput.click();
		}

		openFile(e) {
			const file = e.target.files[0];
			e.target.value = "";
			if (!file) return;
			const reader = new this.win.FileReader();
			reader.onload = (event) => {
				this.editor.value = event.target.result;
				this.savedContent = this.editor.value;
				this.fileName = file.name;
				this.filePath = file.name;
				this.isModified = false;
				this.history = [];
				this.historyIndex = -1;
				this.saveToHistory();
				this._cursor = 0;
				this.lineOffsetsDirty = true;
				this.wordCacheDirty = true;
				this.setMode("normal");
				this.updateTitle();
				this.updateStatus();
				this.showMessage("已打开: " + file.name);
			};
			reader.onerror = () =>
				this.showMessage("文件读取失败: " + file.name, true);
			reader.readAsText(file);
		}

		writeFile(name, force) {
			if (!name) {
				this.saveAs("无标题.txt", force);
				return false;
			}
			this.downloadFile(name, this.editor.value);
			this.savedContent = this.editor.value;
			this.isModified = false;
			this.fileName = name;
			this.filePath = name;
			this.updateTitle();
			this.showMessage("已写入: " + name);
			return true;
		}

		saveAs(name, force) {
			if (!name) return;
			if (!/\.(txt|text)$/i.test(name)) name += ".txt";
			this.downloadFile(name, this.editor.value);
			this.savedContent = this.editor.value;
			this.isModified = false;
			this.fileName = name;
			this.filePath = name;
			this.updateTitle();
			this.showMessage("已另存为: " + name);
		}

		downloadFile(name, content) {
			const blob = new this.win.Blob([content], {
				type: "text/plain;charset=utf-8",
			});
			const url = this.win.URL.createObjectURL(blob);
			const a = this.doc.createElement("a");
			a.href = url;
			a.download = name;
			this.doc.body.appendChild(a);
			a.click();
			a.remove();
			setTimeout(() => this.win.URL.revokeObjectURL(url), 1000);
		}

		quit(force) {
			if (!force && !this.confirmDiscard()) return;
			if (typeof this.options.onQuit === "function") {
				this.options.onQuit();
				return;
			}
			this.win.close();
			setTimeout(() => {
				if (!this.win.closed)
					this.showMessage("浏览器阻止脚本关闭标签页，请手动关闭", true);
			}, 200);
		}

		// ---------- 拖拽 ----------
		_dragEl() {
			return this.dragTarget === this.doc ? this.doc.body : this.dragTarget;
		}

		handleDragOver(e) {
			e.preventDefault();
			e.stopPropagation();
			if (Array.from(e.dataTransfer.types || []).includes("Files")) {
				const el = this._dragEl();
				if (el) el.classList.add("vimmod-drag-over");
			}
		}

		handleDrop(e) {
			e.preventDefault();
			e.stopPropagation();
			const el = this._dragEl();
			if (el) el.classList.remove("vimmod-drag-over");
			const files = e.dataTransfer.files;
			if (!files.length) return;
			if (!this.confirmDiscard()) return;
			const file = files[0];
			if (file.type.startsWith("text/") || /\.(txt|text)$/i.test(file.name)) {
				const reader = new this.win.FileReader();
				reader.onload = (event) => {
					this.editor.value = event.target.result;
					this.savedContent = this.editor.value;
					this.fileName = file.name;
					this.filePath = file.name;
					this.isModified = false;
					this.history = [];
					this.historyIndex = -1;
					this.saveToHistory();
					this._cursor = 0;
					this.lineOffsetsDirty = true;
					this.wordCacheDirty = true;
					this.setMode("normal");
					this.updateTitle();
					this.updateStatus();
					this.showMessage("已打开: " + file.name);
				};
				reader.onerror = () =>
					this.showMessage("文件读取失败: " + file.name, true);
				reader.readAsText(file);
			} else {
				this.showMessage("只能打开文本文件", true);
			}
		}

		handleDragLeave(e) {
			e.preventDefault();
			e.stopPropagation();
			const el = this._dragEl();
			if (el) el.classList.remove("vimmod-drag-over");
		}

		// ---------- 设置与状态 ----------
		updateTitle() {
			this.titleFile.textContent = this.fileName + (this.isModified ? "*" : "");
		}

		updateStatus() {
			const line = this.getLineNumber(this._cursor);
			const col = this.getColumnNumber(this._cursor);
			if (!this.statusLineColumn.classList.contains("vimmod-error")) {
				this.statusLineColumn.textContent = `第 ${line} 行，第 ${col} 列`;
			}
			this.statusCharCount.textContent = `第 ${this._cursor} / ${this.editor.value.length} 个字符`;
			const pendingText =
				this.pending === "clipboard-y" ? " y" : this.pending;
			this.statusShowCmd.textContent = `${this.count}${this.operator}${this.pendingRegister ? '"' + this.pendingRegister : ""}${this.operator ? "" : pendingText}`;
		}

		applyFont() {
			this.editor.style.fontFamily = this.fontFamily;
			this.editor.style.fontStyle = this.fontStyle.includes("italic")
				? "italic"
				: "normal";
			this.editor.style.fontWeight = this.fontStyle.includes("bold")
				? "bold"
				: "normal";
			this.editor.style.fontSize = this.fontSize + "px";
		}

		loadSettings() {
			this.statusBarVisible = this.options.showStatusBar;
			if (!this.options.settingsKey) return;
			try {
				const s = JSON.parse(
					this.win.localStorage.getItem(this.options.settingsKey) || "{}",
				);
				if (s.fontFamily) this.fontFamily = s.fontFamily;
				if (s.fontSize) this.fontSize = s.fontSize;
				if (s.fontStyle) this.fontStyle = s.fontStyle;
				if (s.statusBarVisible !== undefined)
					this.statusBarVisible = s.statusBarVisible;
			} catch (e) {
				console.error("加载设置失败:", e);
			} finally {
				this.statusBar.classList.toggle(
					"vimmod-hidden",
					!this.statusBarVisible,
				);
			}
		}

		saveSettings() {
			if (!this.options.settingsKey) return;
			try {
				this.win.localStorage.setItem(
					this.options.settingsKey,
					JSON.stringify({
						fontFamily: this.fontFamily,
						fontSize: this.fontSize,
						fontStyle: this.fontStyle,
						statusBarVisible: this.statusBarVisible,
					}),
				);
			} catch (e) {
				console.error("保存设置失败:", e);
			}
		}

		handleBeforeUnload(e) {
			if (this.isModified) {
				const message = "您有未保存的更改，确定要离开吗？";
				e.returnValue = message;
				return message;
			}
		}

		// 部分浏览器在 Shift+- 时把 keydown.key 报成 "-"，统一成 Vim 的 "_"
		_pendingKey(e) {
			return e.key === "-" && e.shiftKey ? "_" : e.key;
		}

		// ---------- 普通模式按键分发 ----------
		handleKeyDown(e) {
			// 修饰键单独按下不产生可编辑字符，不能清除 g / f / " 等待定状态
			if (
				[
					"Shift",
					"Control",
					"Alt",
					"Meta",
					"CapsLock",
					"NumLock",
					"ScrollLock",
				].includes(e.key)
			)
				return;
			if (this.mode === "command") return;
			if (this.mode === "insert") return this.handleInsertKey(e);
			if (this.mode === "replace") return this.handleReplaceKey(e);
			if (["visual", "vline", "vblock"].includes(this.mode))
				return this.handleVisualKey(e);
			return this.handleNormalKey(e);
		}

		handleNormalKey(e) {
			e.preventDefault();
			const key = this._pendingKey(e);
			const len = this.editor.value.length;
			const n = this.getCount();
			const clear = () => this.clearStates();

			if (e.ctrlKey && !e.altKey) {
				const k = key.toLowerCase();
				if (k === "r") {
					this.redo();
					clear();
					return;
				}
				if (k === "v") {
					this.startVisual("vblock");
					return;
				}
				if (k === "d") {
					this.moveHalfPage(1);
					clear();
					return;
				}
				if (k === "u") {
					this.moveHalfPage(-1);
					clear();
					return;
				}
				if (k === "f") {
					this.moveFullPage(1);
					clear();
					return;
				}
				if (k === "b") {
					this.moveFullPage(-1);
					clear();
					return;
				}
				if (k === "[") {
					this.setMode("normal");
					return;
				}
				if (k === "e") {
					this.editor.scrollTop += this.getLineHeight();
					clear();
					return;
				}
				if (k === "y") {
					this.editor.scrollTop -= this.getLineHeight();
					clear();
					return;
				}
				if (key === "a") {
					this.incrementNumber(n);
					clear();
					return;
				}
				if (key === "x") {
					this.incrementNumber(-n);
					clear();
					return;
				}
				return;
			}
			if (e.altKey || e.metaKey) return;

			if (key === "Escape") {
				clear();
				this.showMessage("");
				return;
			}

			if (key >= "0" && key <= "9") {
				if (
					key === "0" &&
					this.count === "" &&
					!this.operator &&
					!this.pending
				) {
					this.moveTo(this.getLineStartPos(this.getLineNumber(this._cursor)));
					return;
				}
				this.count += key;
				if (this.count.length > 6) this.count = this.count.slice(-6);
				this.updateStatus();
				return;
			}

			// 寄存器前缀
			if (this.pending === '"') {
				if (/^[a-zA-Z0-9]$/.test(key)) this.pendingRegister = key;
				this.pending = "";
				this.updateStatus();
				return;
			}
			if (key === '"' && !this.operator) {
				this.pending = '"';
				this.updateStatus();
				return;
			}

			// 文本对象前缀（operator 待 iw / aw）
			if (this.objectPrefix) {
				const kind = this.objectPrefix;
				this.objectPrefix = "";
				if ((key === "w" || key === "W") && this.operator) {
					this.applyOperator(
						this.operator,
						this.wordTextObject(kind, key === "W"),
						clear,
					);
				}
				return;
			}

			// g / f / r / z / 标记 等待下一键
			if (this.pending) return this.handlePending(key, n, clear, e);

			// operator 等待 motion
			if (this.operator) {
				if (key === this.operator) {
					this.deleteLines(n, this.operator === "y");
					clear();
					return;
				}
				if (key === "i" || key === "a") {
					this.objectPrefix = key;
					return;
				}
				if (["f", "F", "t", "T"].includes(key)) {
					this.pending = key;
					return;
				}
				if (key === "g") {
					// 等下一个键区分 gg / g_ / g^ / g$ / ge / gE
					this.pending = "operator-g";
					this.updateStatus();
					return;
				}
				const range = this.getMotionRange(key, n);
				this.applyOperator(this.operator, range, clear);
				return;
			}

			switch (key) {
				case "i":
					this.beginInsert("i");
					return;
				case "a":
					this.beginInsert("a");
					return;
				case "I":
					this.beginInsert("I");
					return;
				case "A":
					this.beginInsert("A");
					return;
				case "o":
					this.openLine(false);
					return;
				case "O":
					this.openLine(true);
					return;
				case "R":
					this.beginReplace();
					return;
				case "v":
					this.startVisual("visual");
					return;
				case "V":
					this.startVisual("vline");
					return;
				case "x":
					this.applyOperator(
						"d",
						{
							start: this._cursor,
							end: Math.min(len, this._cursor + n),
							type: "char",
						},
						clear,
					);
					return;
				case "X":
					this.applyOperator(
						"d",
						{
							start: Math.max(0, this._cursor - n),
							end: this._cursor,
							type: "char",
						},
						clear,
					);
					return;
				case "D":
					this.applyOperator(
						"d",
						{
							start: this._cursor,
							end: Math.max(
								this._cursor,
								this.getLineEndExclusive(this.getLineNumber(this._cursor)),
							),
							type: "char",
						},
						clear,
					);
					return;
				case "C":
					this.applyOperator(
						"c",
						{
							start: this._cursor,
							end: Math.max(
								this._cursor,
								this.getLineEndExclusive(this.getLineNumber(this._cursor)),
							),
							type: "char",
						},
						clear,
					);
					return;
				case "s":
					this.applyOperator(
						"c",
						{
							start: this._cursor,
							end: Math.min(len, this._cursor + n),
							type: "char",
						},
						clear,
					);
					return;
				case "S":
					this.changeLines(n);
					clear();
					return;
				case "Y":
					this.deleteLines(n, true);
					clear();
					return;
				case "Z":
					this.pending = "Z";
					this.updateStatus();
					return;
				case "p":
					this.put(true);
					clear();
					return;
				case "P":
					this.put(false);
					clear();
					return;
				case "u":
					this.undo();
					clear();
					return;
				case ".":
					if (this.repeatable) this.repeatable();
					clear();
					return;
				case "/":
					this.openCommandLine("/");
					clear();
					return;
				case "?":
					this.openCommandLine("?");
					clear();
					return;
				case ":":
					this.openCommandLine(":");
					clear();
					return;
				case "n":
					this.repeatSearch(false);
					clear();
					return;
				case "N":
					this.repeatSearch(true);
					clear();
					return;
				case "^":
					this.moveTo(
						this.getLineStartNonBlank(this.getLineNumber(this._cursor)),
					);
					clear();
					return;
				case "$":
					this.moveTo(
						this.getLineLastCharPos(this.getLineNumber(this._cursor)),
					);
					clear();
					return;
				case "*":
					this.searchWord(true);
					clear();
					return;
				case "#":
					this.searchWord(false);
					clear();
					return;
				case "h":
				case "ArrowLeft":
					this.moveHorizontal(-n);
					clear();
					return;
				case "l":
				case "ArrowRight":
					this.moveHorizontal(n);
					clear();
					return;
				case "k":
				case "ArrowUp":
					this.moveVertical(-n);
					clear();
					return;
				case "j":
				case "ArrowDown":
					this.moveVertical(n);
					clear();
					return;
				case "w":
					this.moveTo(this.nextWordStart(this._cursor, n, false));
					clear();
					return;
				case "W":
					this.moveTo(this.nextWordStart(this._cursor, n, true));
					clear();
					return;
				case "b":
					this.moveTo(this.prevWordStart(this._cursor, n, false));
					clear();
					return;
				case "B":
					this.moveTo(this.prevWordStart(this._cursor, n, true));
					clear();
					return;
				case "e":
					this.moveTo(this.nextWordEnd(this._cursor, n, false));
					clear();
					return;
				case "E":
					this.moveTo(this.nextWordEnd(this._cursor, n, true));
					clear();
					return;
				case "G":
					this.moveToLine(n === 1 ? this.lineCount() : n);
					clear();
					return;
				case "{":
					this.moveTo(this.paragraphPos(-n));
					clear();
					return;
				case "}":
					this.moveTo(this.paragraphPos(n));
					clear();
					return;
				case "H":
					this.moveToLine(this.firstVisibleLine());
					clear();
					return;
				case "M":
					this.moveToLine(
						Math.min(
							this.lineCount(),
							this.firstVisibleLine() + Math.floor(this.visibleLineCount() / 2),
						),
					);
					clear();
					return;
				case "L":
					this.moveToLine(
						Math.min(
							this.lineCount(),
							this.firstVisibleLine() + this.visibleLineCount() - 1,
						),
					);
					clear();
					return;
				case ";":
					this.repeatFindChar(true);
					clear();
					return;
				case ",":
					this.repeatFindChar(false);
					clear();
					return;
				case "~":
					this.changeCase(
						this._cursor,
						Math.min(len, this._cursor + 1),
						"toggle",
					);
					clear();
					return;
				case "J":
					this.joinLines(n);
					clear();
					return;
				case "%":
					this.matchBracket();
					clear();
					return;
				case "g":
					this.pending = "g";
					this.updateStatus();
					return;
				case "f":
				case "F":
				case "t":
				case "T":
					this.pending = key;
					this.updateStatus();
					return;
				case "r":
					this.pending = "r";
					this.updateStatus();
					return;
				case "z":
					this.pending = "z";
					this.updateStatus();
					return;
				case "d":
				case "y":
				case "c":
				case ">":
				case "<":
					this.operator = key;
					this.updateStatus();
					return;
				case "m":
					this.pending = "m";
					this.updateStatus();
					return;
				case "'":
				case "`":
					this.pending = key;
					this.updateStatus();
					return;
				case " ":
					// 空格作为自定义前缀；单独按下仍等价 l
					this.pending = " ";
					this.updateStatus();
					return;
				default:
					clear();
					return;
			}
		}

		handlePending(key, count, clear, e) {
			const p = this.pending;
			this.pending = "";
			// 自定义空格前缀：` d/u/f/b` 滚动，` p` 系统剪贴板粘贴，` y{motion}` 系统剪贴板复制
			if (p === " ") {
				if (key === "d") this.moveHalfPage(1);
				else if (key === "u") this.moveHalfPage(-1);
				else if (key === "f") this.moveFullPage(1);
				else if (key === "b") this.moveFullPage(-1);
				else if (key === "p") this._pasteClipboardAtCursor(true);
				else if (key === "y") {
					this.pending = "clipboard-y";
					this.updateStatus();
					return;
				} else {
					// 非组合键：保留空格原本的右移语义，再把该键交给普通模式处理
					this.moveHorizontal(count);
					clear();
					return this.handleNormalKey(e);
				}
				clear();
				return;
			}
			if (p === "clipboard-y") {
				const range =
					key === "y"
						? this.getLineMotionRange(count)
						: this.getMotionRange(key, count);
				this._yankToClipboard(range.start, range.end);
				clear();
				return;
			}
			if (p === "Z") {
				if (key === "Z") {
					if (this.writeFile(this.filePath, false)) this.quit(false);
				}
				clear();
				return;
			}
			if (p === "g-case-U" || p === "g-case-u" || p === "g-case-~") {
				const kindChar = p.slice(-1);
				const kind =
					kindChar === "U" ? "upper" : kindChar === "u" ? "lower" : "toggle";
				if (key === "g" || key === kindChar) {
					const line = this.getLineNumber(this._cursor);
					this.changeCase(
						this.getLineStartPos(line),
						this.getLineEndPos(line) + 1,
						kind,
					);
				} else {
					const range = this.getMotionRange(key, count);
					if (range.end > range.start)
						this.changeCase(range.start, range.end, kind);
				}
				clear();
				return;
			}
			if (p === "operator-g") {
				const line = this.getLineNumber(this._cursor);
				let target;
				if (key === "g") target = this.getLineStartPos(count);
				else if (key === "a") target = this.getLineStartPos(line);
				else if (key === "s") target = this.getLineEndExclusive(line);
				else if (key === "d")
					target = this.getLineStartPos(count === 1 ? this.lineCount() : count);
				else if (key === "_") target = this.getLineEndNonBlank(line);
				else if (key === "^") target = this.getLineStartNonBlank(line);
				else if (key === "$") target = this.getLineEndExclusive(line);
				else if (key === "e")
					target = this.prevWordEnd(this._cursor, count, false);
				else if (key === "E")
					target = this.prevWordEnd(this._cursor, count, true);
				else {
					clear();
					return;
				}
				const op = this.operator;
				this.applyOperator(op, this.rangeBetween(this._cursor, target), clear);
				return;
			}
			if (p === "g") {
				switch (key) {
					case "g":
						this.moveToLine(count);
						break;
					case "G":
						this.moveToLine(this.lineCount());
						break;
					case "d":
						this.moveToLine(count === 1 ? this.lineCount() : count);
						break;
					case "a":
						this.moveTo(this.getLineStartPos(this.getLineNumber(this._cursor)));
						break;
					case "s":
						this.moveTo(
							this.getLineLastCharPos(this.getLineNumber(this._cursor)),
						);
						break;
					case "_":
						this.moveTo(
							this.getLineLastNonBlankPos(this.getLineNumber(this._cursor)),
						);
						break;
					case "^":
						this.moveTo(
							this.getLineStartNonBlank(this.getLineNumber(this._cursor)),
						);
						break;
					case "$":
						this.moveTo(
							this.getLineLastCharPos(this.getLineNumber(this._cursor)),
						);
						break;
					case "e":
						this.moveTo(this.prevWordEnd(this._cursor, count, false));
						break;
					case "E":
						this.moveTo(this.prevWordEnd(this._cursor, count, true));
						break;
					case "i":
						this.beginInsert("I");
						break;
					case "v":
						if (this.lastVisual) {
							this._cursor = this.lastVisual.start;
							this.anchor = this.lastVisual.end;
							this.setMode(
								this.lastVisual.mode === "vline"
									? "vline"
									: this.lastVisual.mode === "vblock"
										? "vblock"
										: "visual",
							);
						}
						break;
					case "U":
					case "u":
					case "~":
						this.pending = "g-case-" + key;
						return;
					default:
						break;
				}
				clear();
				return;
			}
			if (p === "f" || p === "F" || p === "t" || p === "T") {
				this.findChar(
					key,
					p === "f" || p === "t" ? 1 : -1,
					p === "t" || p === "T",
					count,
				);
				clear();
				return;
			}
			if (p === "r") {
				this.replaceChar(key, count);
				clear();
				return;
			}
			if (p === "z") {
				if (key === "z") this.scrollCurrentLine("center");
				else if (key === "t") this.scrollCurrentLine("top");
				else if (key === "b") this.scrollCurrentLine("bottom");
				clear();
				return;
			}
			if (p === "m") {
				if (/^[a-zA-Z]$/.test(key)) {
					this.marks[key] = this._cursor;
					this.showMessage("已设置标记 " + key);
				}
				clear();
				return;
			}
			if (p === "'" || p === "`") {
				if (this.marks[key] !== undefined) this.moveTo(this.marks[key]);
				else this.showMessage("未设置标记 " + key, true);
				clear();
				return;
			}
			clear();
		}
	}

	return VimMod;
});
