// Vim 风格记事本：纯键盘操作，无菜单、无对话框
class VimNotepad {
	constructor() {
		this.editor = document.getElementById("text-editor");
		this.titleFile = document.querySelector(".file-name");
		this.commandLine = document.getElementById("vim-command-line");
		this.commandPrefixEl = document.getElementById("cmd-prefix");
		this.commandInput = document.getElementById("cmd-input");
		this.statusBar = document.getElementById("status-bar");
		this.statusLineColumn = document.getElementById("line-column");
		this.statusCharCount = document.getElementById("char-count");
		this.statusShowCmd = document.getElementById("show-cmd-status");
		this.statusMode = document.getElementById("vim-mode-status");
		this.fileInput = document.getElementById("file-input");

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

		// 设置
		this.fontFamily = "Consolas";
		this.fontSize = 16;
		this.fontStyle = "normal";
		this.statusBarVisible = true;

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
	bindEvents() {
		this.editor.addEventListener("keydown", (e) => this.handleKeyDown(e));
		this.editor.addEventListener("input", () => this.handleInput());
		this.editor.addEventListener("click", () => this.syncCursorFromEditor());
		this.editor.addEventListener("scroll", () => this.updateStatus());

		this.commandInput.addEventListener("keydown", (e) => this.handleCommandKey(e));
		this.fileInput.addEventListener("change", (e) => this.openFile(e));

		document.addEventListener("dragover", (e) => this.handleDragOver(e));
		document.addEventListener("drop", (e) => this.handleDrop(e));
		document.addEventListener("dragleave", (e) => this.handleDragLeave(e));
		window.addEventListener("beforeunload", (e) => this.handleBeforeUnload(e));
	}

	// ---------- 模式与光标 ----------
	setMode(mode) {
		this.mode = mode;
		this.count = "";
		this.operator = "";
		this.pending = "";
		this.objectPrefix = "";
		this.statusShowCmd.textContent = "";
		const block = ["normal", "replace", "visual", "vline", "vblock"].includes(mode);
		this.editor.classList.toggle("vim-block-cursor", block);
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
		else if (top + lh > viewBottom) this.editor.scrollTop = top + lh - this.editor.clientHeight;
	}

	showMessage(text, isError = false) {
		this.clearTimeout();
		if (!text) {
			this.statusLineColumn.textContent = `第 ${this.getLineNumber(this._cursor)} 行，第 ${this.getColumnNumber(this._cursor)} 列`;
			this.statusLineColumn.classList.remove("error");
			return;
		}
		this.statusLineColumn.textContent = text;
		this.statusLineColumn.classList.toggle("error", isError);
		this.messageTimer = setTimeout(() => this.showMessage(""), 4000);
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
		return this.findLineIndex(Math.max(0, Math.min(pos, this.editor.value.length))) + 1;
	}

	getColumnNumber(pos) {
		this.ensureLineOffsets();
		const clamped = Math.max(0, Math.min(pos, this.editor.value.length));
		const lineIndex = this.findLineIndex(clamped);
		const lineStart = this.lineOffsets[lineIndex];
		let column = clamped - lineStart;
		if (column > 0 && this.editor.value.charAt(lineStart + column - 1) === "\r") column--;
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

	getPositionFromLineColumn(lineNumber, columnNumber) {
		this.ensureLineOffsets();
		if (lineNumber < 1 || lineNumber > this.lineOffsets.length) return this.editor.value.length;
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

	getLineHeight() {
		return parseFloat(getComputedStyle(this.editor).lineHeight) || 22;
	}

	firstVisibleLine() {
		return Math.max(1, Math.floor(this.editor.scrollTop / this.getLineHeight()) + 1);
	}

	visibleLineCount() {
		return Math.max(1, Math.floor(this.editor.clientHeight / this.getLineHeight()));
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
		const ws = [], we = [], bs = [], be = [];
		let i = 0;
		while (i < text.length) {
			if (/\s/.test(text[i])) { i++; continue; }
			ws.push(i);
			const cls = this.charClass(text[i]);
			while (i < text.length && !/\s/.test(text[i]) && this.charClass(text[i]) === cls) i++;
			we.push(i - 1);
		}
		i = 0;
		while (i < text.length) {
			if (/\s/.test(text[i])) { i++; continue; }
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
			if (arr[i] < pos) { idx = i; break; }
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
			if (arr[i] < pos) { idx = i; break; }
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
		this.moveVertical(Math.max(1, Math.floor(this.visibleLineCount() / 2)) * dir);
	}

	moveFullPage(dir) {
		this.moveVertical(Math.max(1, this.visibleLineCount() - 1) * dir);
	}

	moveToLine(lineNumber) {
		this.moveTo(this.getLineStartPos(Math.max(1, Math.min(lineNumber, this.lineCount()))));
	}

	moveToParagraph(dir) {
		const lines = this.editor.value.split("\n");
		let line = this.getLineNumber(this._cursor) - 1;
		let moved = 0;
		if (dir > 0) {
			for (let i = line + 1; i < lines.length; i++) {
				if (lines[i].trim() === "") { line = i; moved++; if (moved >= 1) break; }
			}
			if (moved === 0) line = lines.length - 1;
		} else {
			for (let i = line - 1; i >= 0; i--) {
				if (lines[i].trim() === "") { line = i; moved++; if (moved >= 1) break; }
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
				if (pairs[text[i]] || rev[text[i]]) { start = i; ch = text[i]; break; }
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
				else if (text[i] === close) { depth--; if (depth === 0) { this.moveTo(i); return; } }
			}
		} else {
			for (let i = start; i >= 0; i--) {
				if (text[i] === close) depth++;
				else if (text[i] === open) { depth--; if (depth === 0) { this.moveTo(i); return; } }
			}
		}
	}

	incrementNumber(delta) {
		const text = this.editor.value;
		const m = /-?\d+/.exec(text.slice(this._cursor));
		if (!m) { this.showMessage("光标下没有数字", true); return; }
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
			return this.namedRegisters[name.toLowerCase()] || { text: "", type: "char" };
		}
		return this.register;
	}

	setRegister(text, type) {
		this.register = { text, type };
		const name = this.pendingRegister;
		if (name && /^[a-zA-Z]$/.test(name)) {
			this.namedRegisters[name.toLowerCase()] = { text, type };
		}
		this.pendingRegister = "";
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
		if (this.historyIndex <= 0) { this.showMessage("已经是最新状态"); return; }
		this.restoreHistory(this.historyIndex - 1);
	}

	redo() {
		if (this.historyIndex >= this.history.length - 1) { this.showMessage("没有可重做的更改"); return; }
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

	getMotionRange(key, count) {
		const cur = this._cursor;
		const len = this.editor.value.length;
		const line = this.getLineNumber(cur);
		switch (key) {
			case "h": return { start: Math.max(0, cur - count), end: cur, type: "char" };
			case "l": case " ": return { start: cur, end: Math.min(len, cur + count), type: "char" };
			case "0": return { start: this.getLineStartPos(line), end: cur, type: "char" };
			case "^": return this.rangeBetween(this.getLineStartNonBlank(line), cur);
			case "$": return { start: cur, end: this.getLineEndPos(line) + 1, type: "char" };
			case "g_": return this.rangeBetween(this.getLineEndNonBlank(line), cur);
			case "w": return this.rangeBetween(cur, this.nextWordStart(cur, count, false));
			case "W": return this.rangeBetween(cur, this.nextWordStart(cur, count, true));
			case "b": return this.rangeBetween(cur, this.prevWordStart(cur, count, false));
			case "B": return this.rangeBetween(cur, this.prevWordStart(cur, count, true));
			case "e": return this.rangeBetween(cur, Math.min(len, this.nextWordEnd(cur, count, false) + 1));
			case "E": return this.rangeBetween(cur, Math.min(len, this.nextWordEnd(cur, count, true) + 1));
			case "j": return this.rangeBetween(cur, this.getPositionFromLineColumn(Math.min(this.lineCount(), line + count), this.getColumnNumber(cur)));
			case "k": return this.rangeBetween(cur, this.getPositionFromLineColumn(Math.max(1, line - count), this.getColumnNumber(cur)));
			case "G": return this.rangeBetween(cur, this.getLineStartPos(count === 1 ? this.lineCount() : count));
			case "gg": return this.rangeBetween(cur, this.getLineStartPos(count));
			case "{": return this.rangeBetween(cur, this.paragraphPos(-count));
			case "}": return this.rangeBetween(cur, this.paragraphPos(count));
			default: return { start: cur, end: cur, type: "char" };
		}
	}

	paragraphPos(dir) {
		const lines = this.editor.value.split("\n");
		let line = this.getLineNumber(this._cursor) - 1;
		let moved = 0;
		if (dir > 0) {
			for (let i = line + 1; i < lines.length; i++) {
				if (lines[i].trim() === "") { line = i; moved++; if (moved >= dir) break; }
			}
			if (moved === 0) line = lines.length - 1;
		} else {
			for (let i = line - 1; i >= 0; i--) {
				if (lines[i].trim() === "") { line = i; moved++; if (moved >= -dir) break; }
			}
			if (moved === 0) line = 0;
		}
		return this.getLineStartPos(line + 1);
	}

	applyOperator(op, range, clear, recordRepeat = true) {
		let { start, end, type } = range;
		clear();
		if (end <= start) return;
		const text = this.editor.value;
		const seg = text.slice(start, end);
		if (op === "y") {
			this.setRegister(seg, type);
			this._cursor = type === "line" ? start : start;
			this.renderCursor();
			this.showMessage(`已复制 ${seg.length} 个字符`);
			return;
		}
		if (op === "d" || op === "c") {
			this.setRegister(seg, type);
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
			if (recordRepeat) this.repeatable = () => this.applyOperator(op, range, () => {}, false);
			return;
		}
		if (op === ">" || op === "<") {
			const sl = this.getLineNumber(start);
			const el = this.getLineNumber(Math.max(start, end - 1));
			this.indentLines(sl, el, op === ">" ? 1 : -1);
			if (recordRepeat) this.repeatable = () => this.applyOperator(op, range, () => {}, false);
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
			if (this._cursor >= starts[i] && this._cursor <= ends[i]) { idx = i; break; }
		}
		if (idx === -1) idx = starts.findIndex((p) => p > this._cursor);
		if (idx === -1) return { start: this._cursor, end: this._cursor, type: "char" };
		let start = starts[idx];
		let end = ends[idx] + 1;
		if (kind === "a") {
			while (end < text.length && /\s/.test(text.charAt(end))) end++;
			if (start > 0 && /\s/.test(text.charAt(start - 1))) {
				while (start > 0 && /\s/.test(text.charAt(start - 1))) start--;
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
		if (this._cursor === this.editor.value.length && this._cursor > 0 && this.editor.value.endsWith("\n")) {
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

	put(after) {
		const reg = this.getRegister();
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
			const pos = after ? Math.min(this._cursor + 1, text.length) : this._cursor;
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
		for (let i = 1; i < parts.length; i++) joined += " " + parts[i].replace(/^[ \t]+/, "");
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
		else out = seg.replace(/[a-zA-Z]/g, (ch) =>
			ch === ch.toUpperCase() ? ch.toLowerCase() : ch.toUpperCase());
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
		else if (kind === "A") this._cursor = this.getLineEndPos(this.getLineNumber(this._cursor));
		else if (kind === "I") this._cursor = this.getLineStartNonBlank(this.getLineNumber(this._cursor));
		this.setMode("insert");
		this.editor.focus();
	}

	openLine(above) {
		this.insertStartContent = this.editor.value;
		const line = this.getLineNumber(this._cursor);
		const pos = above ? this.getLineStartPos(line) : this.getLineEndPos(line) + 1;
		this.replaceRange(pos, pos, "\n");
		this._cursor = pos + 1;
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
				this.editor.value = this.editor.value.slice(0, lineStart) + this.editor.value.slice(lineStart + 4);
				this._cursor = start - 4;
			} else if (this.editor.value.charAt(lineStart) === "\t") {
				this.editor.value = this.editor.value.slice(0, lineStart) + this.editor.value.slice(lineStart + 1);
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

	visualOperate(op) {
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
		if (e <= s) { this.exitVisual(); return; }
		const text = this.editor.value;
		const seg = text.slice(s, e);
		this.setRegister(seg, type);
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
			const reg = this.getRegister();
			this.editor.value = text.slice(0, s) + reg.text + text.slice(e);
			this._cursor = s + reg.text.length;
			this.markTextChanged(false);
			this.saveToHistory();
			this.setMode("normal");
			return;
		}
		if (op === "~" || op === "u" || op === "U") {
			this.changeCase(s, e, op === "~" ? "toggle" : op === "u" ? "lower" : "upper");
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

	handleVisualKey(e) {
		e.preventDefault();
		const key = e.key;
		const n = this.getCount();
		const clear = () => this.clearStates();

		if (key === "Escape" || (e.ctrlKey && e.key === "[")) { this.exitVisual(); return; }
		if (e.ctrlKey) {
			const k = key.toLowerCase();
			if (k === "v") { this.setMode("vblock"); return; }
			if (k === "d") { this.moveHalfPage(1); this.renderCursor(); return; }
			if (k === "u") { this.moveHalfPage(-1); this.renderCursor(); return; }
			return;
		}
		if (key >= "0" && key <= "9") {
			if (key === "0" && this.count === "") { this.moveTo(this.getLineStartPos(this.getLineNumber(this._cursor))); this.renderCursor(); return; }
			this.count += key;
			this.updateStatus();
			return;
		}
		if (this.pending === "f" || this.pending === "F" || this.pending === "t" || this.pending === "T") {
			const p = this.pending;
			this.pending = "";
			this.findChar(key, p === "f" || p === "t" ? 1 : -1, p === "t" || p === "T", n);
			this.renderCursor();
			clear();
			return;
		}
		if (this.pending === "g") {
			this.pending = "";
			const line = this.getLineNumber(this._cursor);
			if (key === "g") this.moveToLine(n);
			else if (key === "G") this.moveToLine(this.lineCount());
			else if (key === "_") this.moveTo(this.getLineEndNonBlank(line));
			else if (key === "^") this.moveTo(this.getLineStartNonBlank(line));
			else if (key === "$") this.moveTo(this.getLineEndPos(line));
			else if (key === "e") this.moveTo(this.prevWordEnd(this._cursor, n, false));
			else if (key === "E") this.moveTo(this.prevWordEnd(this._cursor, n, true));
			this.renderCursor();
			clear();
			return;
		}

		switch (key) {
			case "h": case "ArrowLeft": this.moveHorizontal(-n); break;
			case "l": case "ArrowRight": this.moveHorizontal(n); break;
			case "k": case "ArrowUp": this.moveVertical(-n); break;
			case "j": case "ArrowDown": this.moveVertical(n); break;
			case "w": this.moveTo(this.nextWordStart(this._cursor, n, false)); break;
			case "W": this.moveTo(this.nextWordStart(this._cursor, n, true)); break;
			case "b": this.moveTo(this.prevWordStart(this._cursor, n, false)); break;
			case "B": this.moveTo(this.prevWordStart(this._cursor, n, true)); break;
			case "e": this.moveTo(this.nextWordEnd(this._cursor, n, false)); break;
			case "E": this.moveTo(this.nextWordEnd(this._cursor, n, true)); break;
			case "0": this.moveTo(this.getLineStartPos(this.getLineNumber(this._cursor))); break;
			case "^": this.moveTo(this.getLineStartNonBlank(this.getLineNumber(this._cursor))); break;
			case "$": this.moveTo(this.getLineEndPos(this.getLineNumber(this._cursor))); break;
			case "G": this.moveToLine(n === 1 ? this.lineCount() : n); break;
			case "g": this.pending = "g"; this.updateStatus(); return;
			case "f": case "F": case "t": case "T": this.pending = key; this.updateStatus(); return;
			case "o": {
				const a = this.anchor;
				this.anchor = this._cursor;
				this._cursor = a;
				break;
			}
			case "v": this.setMode("visual"); return;
			case "V": this.setMode("vline"); return;
			case "d": case "x": this.visualOperate("d"); return;
			case "c": this.visualOperate("c"); return;
			case "y": case "Y": this.visualOperate("y"); return;
			case "p": this.visualOperate("p"); return;
			case "~": this.visualOperate("~"); return;
			case "u": this.visualOperate("u"); return;
			case "U": this.visualOperate("U"); return;
			case ">": this.visualOperate(">"); return;
			case "<": this.visualOperate("<"); return;
			default: clear(); return;
		}
		this.renderCursor();
		this.ensureVisible(this._cursor);
		clear();
	}

	// ---------- 查找 ----------
	search(pattern, dir) {
		if (!pattern) { this.showMessage("未输入搜索模式", true); return; }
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
		if (matches.length === 0) { this.showMessage("找不到匹配: " + pattern, true); return; }
		let target = -1;
		if (dir > 0) target = matches.find((p) => p > this._cursor);
		else {
			const before = matches.filter((p) => p < this._cursor);
			target = before.length ? before[before.length - 1] : -1;
		}
		if (target === -1) target = dir > 0 ? matches[0] : matches[matches.length - 1];
		this.moveTo(target);
		this.showMessage("已找到匹配");
	}

	repeatSearch(reverse) {
		if (!this.searchPattern) { this.showMessage("没有可重复的搜索", true); return; }
		this.search(this.searchPattern, reverse ? -this.searchDir : this.searchDir);
	}

	findChar(ch, dir, till, count) {
		const text = this.editor.value;
		let idx = this._cursor;
		for (let n = 0; n < count; n++) {
			let found = -1;
			if (dir > 0) {
				for (let i = idx + 1; i < text.length; i++) {
					if (text[i] === ch) { found = i; break; }
				}
			} else {
				for (let i = idx - 1; i >= 0; i--) {
					if (text[i] === ch) { found = i; break; }
				}
			}
			if (found === -1) { this.showMessage("找不到字符: " + ch, true); return; }
			idx = found;
		}
		let target = idx;
		if (till) target = dir > 0 ? Math.max(0, idx - 1) : Math.min(text.length, idx + 1);
		this.moveTo(target);
		this.lastFind = { ch, dir, till, count };
	}

	repeatFindChar(forward) {
		if (!this.lastFind) { this.showMessage("没有可重复的 f/F/t/T", true); return; }
		const f = this.lastFind;
		this.findChar(f.ch, forward ? f.dir : -f.dir, f.till, f.count);
	}

	searchWord(forward) {
		const text = this.editor.value;
		const cur = this._cursor;
		if (cur >= text.length) return;
		const cls = this.charClass(text[cur]);
		if (cls === "s") { this.showMessage("光标下不是单词", true); return; }
		let start = cur;
		let end = cur + 1;
		while (start > 0 && this.charClass(text[start - 1]) === cls) start--;
		while (end < text.length && this.charClass(text[end]) === cls) end++;
		const word = text.slice(start, end).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		this.search("\\b" + word + "\\b", forward ? 1 : -1);
	}

	// ---------- 命令行 ----------
	openCommandLine(kind) {
		this.cmdKind = kind;
		this.commandPrefixEl.textContent = kind;
		this.commandInput.value = "";
		this.commandLine.classList.add("active");
		this.statusBar.classList.add("hidden");
		this.mode = "command";
		this.statusMode.textContent = "命令行模式";
		this.commandInput.focus();
	}

	closeCommandLine() {
		this.commandLine.classList.remove("active");
		this.statusBar.classList.remove("hidden");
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
		if (/^\d+$/.test(cmd)) { this.moveToLine(parseInt(cmd, 10)); return; }
		if (/^(h|help)$/.test(cmd)) { this.showHelp(); return; }
		const qm = cmd.match(/^q(!)?$/);
		if (qm) { this.quit(!!qm[1]); return; }
		if (/^(wq|x|exit)$/.test(cmd)) { if (this.writeFile(this.filePath, false)) this.quit(false); return; }

		let m = cmd.match(/^(w|write)(!?)(?:\s+(.*))?$/);
		if (m) { this.writeFile(m[3] ? m[3].trim() : this.filePath, !!m[2]); return; }

		m = cmd.match(/^(sav|saveas)(!?)\s+(.+)$/);
		if (m) { this.saveAs(m[3].trim(), !!m[2]); return; }

		m = cmd.match(/^(e|edit)(!?)(?:\s+(.*))?$/);
		if (m) {
			if (!m[3] || !m[3].trim()) this.openFileDialog();
			else this.openFileByName(m[3].trim(), !!m[2]);
			return;
		}

		m = cmd.match(/^(enew|ene)(!?)$/);
		if (m) { this.newBuffer(!!m[2]); return; }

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
			if (!m[1]) this.showMessage("guifont=Consolas:h16, laststatus, nolaststatus");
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
		if (!matches || matches.length === 0) { this.showMessage("找不到匹配: " + pattern, true); return; }
		const count = matches.length;
		const newBlock = block.replace(re, () => replacement);
		this.editor.value = this.editor.value.slice(0, start) + newBlock + this.editor.value.slice(end);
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
			this.statusBar.classList.remove("hidden");
			this.saveSettings();
		} else if (arg === "nolaststatus") {
			this.statusBarVisible = false;
			this.statusBar.classList.add("hidden");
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
		alert(text);
	}

	// ---------- 文件操作 ----------
	confirmDiscard() {
		return !this.isModified || confirm("更改尚未保存，确定放弃吗？");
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
		this.showMessage("浏览器安全限制：无法按路径直接打开，已打开文件选择器", true);
		this.fileInput.click();
	}

	openFile(e) {
		const file = e.target.files[0];
		e.target.value = "";
		if (!file) return;
		const reader = new FileReader();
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
		reader.onerror = () => this.showMessage("文件读取失败: " + file.name, true);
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
		const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = name;
		document.body.appendChild(a);
		a.click();
		document.body.removeChild(a);
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	}

	quit(force) {
		if (!force && !this.confirmDiscard()) return;
		window.close();
		setTimeout(() => {
			if (!window.closed) this.showMessage("浏览器阻止脚本关闭标签页，请手动关闭", true);
		}, 200);
	}

	// ---------- 拖拽 ----------
	handleDragOver(e) {
		e.preventDefault();
		e.stopPropagation();
		if (Array.from(e.dataTransfer.types || []).includes("Files")) {
			document.body.classList.add("drag-over");
		}
	}

	handleDrop(e) {
		e.preventDefault();
		e.stopPropagation();
		document.body.classList.remove("drag-over");
		const files = e.dataTransfer.files;
		if (!files.length) return;
		if (!this.confirmDiscard()) return;
		const file = files[0];
		if (file.type.startsWith("text/") || /\.(txt|text)$/i.test(file.name)) {
			const reader = new FileReader();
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
			reader.onerror = () => this.showMessage("文件读取失败: " + file.name, true);
			reader.readAsText(file);
		} else {
			this.showMessage("只能打开文本文件", true);
		}
	}

	handleDragLeave(e) {
		e.preventDefault();
		e.stopPropagation();
		document.body.classList.remove("drag-over");
	}

	// ---------- 设置与状态 ----------
	updateTitle() {
		this.titleFile.textContent = this.fileName + (this.isModified ? "*" : "");
	}

	updateStatus() {
		const line = this.getLineNumber(this._cursor);
		const col = this.getColumnNumber(this._cursor);
		if (!this.statusLineColumn.classList.contains("error")) {
			this.statusLineColumn.textContent = `第 ${line} 行，第 ${col} 列`;
		}
		this.statusCharCount.textContent = `第 ${this._cursor} / ${this.editor.value.length} 个字符`;
		this.statusShowCmd.textContent = `${this.count}${this.operator}${this.pendingRegister ? '"' + this.pendingRegister : ""}${this.operator ? "" : this.pending}`;
	}

	applyFont() {
		this.editor.style.fontFamily = this.fontFamily;
		this.editor.style.fontStyle = this.fontStyle.includes("italic") ? "italic" : "normal";
		this.editor.style.fontWeight = this.fontStyle.includes("bold") ? "bold" : "normal";
		this.editor.style.fontSize = this.fontSize + "px";
	}

	loadSettings() {
		try {
			const s = JSON.parse(localStorage.getItem("notepadSettings") || "{}");
			if (s.fontFamily) this.fontFamily = s.fontFamily;
			if (s.fontSize) this.fontSize = s.fontSize;
			if (s.fontStyle) this.fontStyle = s.fontStyle;
			if (s.statusBarVisible !== undefined) this.statusBarVisible = s.statusBarVisible;
			this.statusBar.classList.toggle("hidden", !this.statusBarVisible);
		} catch (e) {
			console.error("加载设置失败:", e);
		}
	}

	saveSettings() {
		try {
			localStorage.setItem("notepadSettings", JSON.stringify({
				fontFamily: this.fontFamily,
				fontSize: this.fontSize,
				fontStyle: this.fontStyle,
				statusBarVisible: this.statusBarVisible,
			}));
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

	// ---------- 普通模式按键分发 ----------
	handleKeyDown(e) {
		if (this.mode === "command") return;
		if (this.mode === "insert") return this.handleInsertKey(e);
		if (this.mode === "replace") return this.handleReplaceKey(e);
		if (["visual", "vline", "vblock"].includes(this.mode)) return this.handleVisualKey(e);
		return this.handleNormalKey(e);
	}

	handleNormalKey(e) {
		e.preventDefault();
		const key = e.key;
		const len = this.editor.value.length;
		const n = this.getCount();
		const clear = () => this.clearStates();

		if (e.ctrlKey && !e.altKey) {
			const k = key.toLowerCase();
			if (k === "r") { this.redo(); clear(); return; }
			if (k === "v") { this.startVisual("vblock"); return; }
			if (k === "d") { this.moveHalfPage(1); clear(); return; }
			if (k === "u") { this.moveHalfPage(-1); clear(); return; }
			if (k === "f") { this.moveFullPage(1); clear(); return; }
			if (k === "b") { this.moveFullPage(-1); clear(); return; }
			if (k === "[") { this.setMode("normal"); return; }
			if (k === "e") { this.editor.scrollTop += this.getLineHeight(); clear(); return; }
			if (k === "y") { this.editor.scrollTop -= this.getLineHeight(); clear(); return; }
			if (key === "a") { this.incrementNumber(n); clear(); return; }
			if (key === "x") { this.incrementNumber(-n); clear(); return; }
			return;
		}
		if (e.altKey || e.metaKey) return;

		if (key === "Escape") { clear(); this.showMessage(""); return; }

		if (key >= "0" && key <= "9") {
			if (key === "0" && this.count === "" && !this.operator && !this.pending) {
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
				this.applyOperator(this.operator, this.wordTextObject(kind, key === "W"), clear);
			}
			return;
		}

		// g / f / r / z / 标记 等待下一键
		if (this.pending) return this.handlePending(key, n, clear);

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
				const range = this.rangeBetween(this._cursor, this.getLineStartPos(n));
				this.applyOperator(this.operator, range, clear);
				return;
			}
			const range = this.getMotionRange(key, n);
			this.applyOperator(this.operator, range, clear);
			return;
		}

		switch (key) {
			case "i": this.beginInsert("i"); return;
			case "a": this.beginInsert("a"); return;
			case "I": this.beginInsert("I"); return;
			case "A": this.beginInsert("A"); return;
			case "o": this.openLine(false); return;
			case "O": this.openLine(true); return;
			case "R": this.beginReplace(); return;
			case "v": this.startVisual("visual"); return;
			case "V": this.startVisual("vline"); return;
			case "x": this.applyOperator("d", { start: this._cursor, end: Math.min(len, this._cursor + n), type: "char" }, clear); return;
			case "X": this.applyOperator("d", { start: Math.max(0, this._cursor - n), end: this._cursor, type: "char" }, clear); return;
			case "D": this.applyOperator("d", { start: this._cursor, end: this.getLineEndPos(this.getLineNumber(this._cursor)) + 1, type: "char" }, clear); return;
			case "C": this.applyOperator("c", { start: this._cursor, end: this.getLineEndPos(this.getLineNumber(this._cursor)) + 1, type: "char" }, clear); return;
			case "s": this.applyOperator("c", { start: this._cursor, end: Math.min(len, this._cursor + n), type: "char" }, clear); return;
			case "S": this.changeLines(n); clear(); return;
			case "Y": this.deleteLines(n, true); clear(); return;
			case "Z": this.pending = "Z"; this.updateStatus(); return;
			case "p": this.put(true); clear(); return;
			case "P": this.put(false); clear(); return;
			case "u": this.undo(); clear(); return;
			case ".": if (this.repeatable) this.repeatable(); clear(); return;
			case "/": this.openCommandLine("/"); clear(); return;
			case "?": this.openCommandLine("?"); clear(); return;
			case ":": this.openCommandLine(":"); clear(); return;
			case "n": this.repeatSearch(false); clear(); return;
			case "N": this.repeatSearch(true); clear(); return;
			case "*": this.searchWord(true); clear(); return;
			case "#": this.searchWord(false); clear(); return;
			case "h": case "ArrowLeft": this.moveHorizontal(-n); clear(); return;
			case "l": case "ArrowRight": this.moveHorizontal(n); clear(); return;
			case "k": case "ArrowUp": this.moveVertical(-n); clear(); return;
			case "j": case "ArrowDown": this.moveVertical(n); clear(); return;
			case "w": this.moveTo(this.nextWordStart(this._cursor, n, false)); clear(); return;
			case "W": this.moveTo(this.nextWordStart(this._cursor, n, true)); clear(); return;
			case "b": this.moveTo(this.prevWordStart(this._cursor, n, false)); clear(); return;
			case "B": this.moveTo(this.prevWordStart(this._cursor, n, true)); clear(); return;
			case "e": this.moveTo(this.nextWordEnd(this._cursor, n, false)); clear(); return;
			case "E": this.moveTo(this.nextWordEnd(this._cursor, n, true)); clear(); return;
			case "G": this.moveToLine(n === 1 ? this.lineCount() : n); clear(); return;
			case "{": this.moveTo(this.paragraphPos(-n)); clear(); return;
			case "}": this.moveTo(this.paragraphPos(n)); clear(); return;
			case "H": this.moveToLine(this.firstVisibleLine()); clear(); return;
			case "M": this.moveToLine(Math.min(this.lineCount(), this.firstVisibleLine() + Math.floor(this.visibleLineCount() / 2))); clear(); return;
			case "L": this.moveToLine(Math.min(this.lineCount(), this.firstVisibleLine() + this.visibleLineCount() - 1)); clear(); return;
			case ";": this.repeatFindChar(true); clear(); return;
			case ",": this.repeatFindChar(false); clear(); return;
			case "~": this.changeCase(this._cursor, Math.min(len, this._cursor + 1), "toggle"); clear(); return;
			case "J": this.joinLines(n); clear(); return;
			case "%": this.matchBracket(); clear(); return;
			case "g": this.pending = "g"; this.updateStatus(); return;
			case "f": case "F": case "t": case "T": this.pending = key; this.updateStatus(); return;
			case "r": this.pending = "r"; this.updateStatus(); return;
			case "z": this.pending = "z"; this.updateStatus(); return;
			case "d": case "y": case "c": case ">": case "<": this.operator = key; this.updateStatus(); return;
			case "m": this.pending = "m"; this.updateStatus(); return;
			case "'": case "`": this.pending = key; this.updateStatus(); return;
			case " ": this.moveHorizontal(n); clear(); return;
			default: clear(); return;
		}
	}

	handlePending(key, count, clear) {
		const p = this.pending;
		this.pending = "";
		if (p === "Z") {
			if (key === "Z") {
				if (this.writeFile(this.filePath, false)) this.quit(false);
			}
			clear();
			return;
		}
		if (p === "g-case-U" || p === "g-case-u" || p === "g-case-~") {
			const kindChar = p.slice(-1);
			const kind = kindChar === "U" ? "upper" : kindChar === "u" ? "lower" : "toggle";
			if (key === "g" || key === kindChar) {
				const line = this.getLineNumber(this._cursor);
				this.changeCase(this.getLineStartPos(line), this.getLineEndPos(line) + 1, kind);
			} else {
				const range = this.getMotionRange(key, count);
				if (range.end > range.start) this.changeCase(range.start, range.end, kind);
			}
			clear();
			return;
		}
		if (p === "g") {
			switch (key) {
				case "g": this.moveToLine(count); break;
				case "G": this.moveToLine(this.lineCount()); break;
				case "_": this.moveTo(this.getLineEndNonBlank(this.getLineNumber(this._cursor))); break;
				case "^": this.moveTo(this.getLineStartNonBlank(this.getLineNumber(this._cursor))); break;
				case "$": this.moveTo(this.getLineEndPos(this.getLineNumber(this._cursor))); break;
				case "e": this.moveTo(this.prevWordEnd(this._cursor, count, false)); break;
				case "E": this.moveTo(this.prevWordEnd(this._cursor, count, true)); break;
				case "i": this.beginInsert("I"); break;
				case "v": if (this.lastVisual) {
					this._cursor = this.lastVisual.start;
					this.anchor = this.lastVisual.end;
					this.setMode(this.lastVisual.mode === "vline" ? "vline" : this.lastVisual.mode === "vblock" ? "vblock" : "visual");
				} break;
				case "U": case "u": case "~":
					this.pending = "g-case-" + key;
					return;
				default: break;
			}
			clear();
			return;
		}
		if (p === "f" || p === "F" || p === "t" || p === "T") {
			this.findChar(key, p === "f" || p === "t" ? 1 : -1, p === "t" || p === "T", count);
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

document.addEventListener("DOMContentLoaded", () => {
	window.vimNotepad = new VimNotepad();
});
