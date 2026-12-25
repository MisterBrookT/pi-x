// A small virtual terminal for the main-screen TUI renderer (tests/core/flow-tui-jitter.test.mjs). It replays the bytes Pi writes
// into a scrolling buffer (scrollback + viewport) and keeps the visible text per row; colours, hyperlinks and images are
// dropped (an inverse space shows as ▮, the editor cursor). Enough of VT100 for what pi-tui's TuiMainScreen emits: CR, LF, CSI A/B/C/D/G/H/J/K, SGR, OSC, APC.
export class VirtualScreen {
	constructor(rows) { this.rows = rows; this.inverse = false; this.lines = [""]; this.row = 0; this.col = 0; }
	get top() { return Math.max(0, this.lines.length - this.rows); }
	/** The visible rows, top to bottom, trailing spaces trimmed. */
	screen() { return this.raw().map((l) => l.replace(/\s+$/, "")); }
	/** The visible rows with trailing spaces kept (a typed space shows only here). */
	raw() { const v = this.lines.slice(this.top, this.top + this.rows); while (v.length < this.rows) v.push(""); return v; }
	put(ch) {
		const line = this.lines[this.row] ?? "";
		const padded = line.length < this.col ? line + " ".repeat(this.col - line.length) : line;
		this.lines[this.row] = padded.slice(0, this.col) + ch + padded.slice(this.col + 1);
		this.col++;
	}
	newline() { this.row++; while (this.lines.length <= this.row) this.lines.push(""); }
	write(data) {
		const s = String(data);
		for (let i = 0; i < s.length;) {
			const c = s[i];
			if (c === "\x1b") {
				const n = s[i + 1];
				if (n === "[") {
					const m = /^\x1b\[([?>=]?)([\d;]*)([ -\/]*)([@-~])/.exec(s.slice(i, i + 32));
					if (!m) { i++; continue; }
					this.csi(m[1], m[2], m[4]);
					i += m[0].length; continue;
				}
				if (n === "]" || n === "_" || n === "P" || n === "^") { // OSC / APC / DCS: skip to BEL or ST
					let j = i + 2;
					while (j < s.length && s[j] !== "\x07" && !(s[j] === "\x1b" && s[j + 1] === "\\")) j++;
					i = s[j] === "\x07" ? j + 1 : j + 2; continue;
				}
				i += 2; continue;
			}
			if (c === "\r") { this.col = 0; i++; continue; }
			if (c === "\n") { this.newline(); i++; continue; }
			const cp = s.codePointAt(i); const ch = String.fromCodePoint(cp);
			if (cp >= 0x20) this.put(this.inverse && ch === " " ? "▮" : ch); // the editor's fake cursor is an inverse space
			i += ch.length;
		}
	}
	csi(priv, params, final) {
		if (priv) return; // ?2026h/l, ?25h/l, kitty keyboard queries...
		if (final === "m") { for (const x of params.split(";")) { if (x === "7") this.inverse = true; else if (x === "27" || x === "0" || x === "") this.inverse = false; } return; }
		const p = params.split(";").map((x) => (x === "" ? undefined : Number(x)));
		const n = p[0] ?? 1;
		const top = this.top;
		switch (final) {
			case "A": this.row = Math.max(top, this.row - n); break;
			case "B": this.row = Math.min(top + this.rows - 1, this.row + n); while (this.lines.length <= this.row) this.lines.push(""); break;
			case "C": this.col += n; break;
			case "D": this.col = Math.max(0, this.col - n); break;
			case "G": this.col = n - 1; break;
			case "H": this.row = top + (p[0] ?? 1) - 1; this.col = (p[1] ?? 1) - 1; while (this.lines.length <= this.row) this.lines.push(""); break;
			case "K": { const l = this.lines[this.row] ?? ""; const mode = p[0] ?? 0; this.lines[this.row] = mode === 2 ? "" : mode === 0 ? l.slice(0, this.col) : " ".repeat(this.col) + l.slice(this.col); break; }
			case "J": {
				const mode = p[0] ?? 0;
				if (mode === 3) { this.lines = this.lines.slice(top); this.row -= top; }
				else if (mode === 2) for (let r = top; r < this.lines.length; r++) this.lines[r] = "";
				else if (mode === 0) { this.lines[this.row] = (this.lines[this.row] ?? "").slice(0, this.col); for (let r = this.row + 1; r < this.lines.length; r++) this.lines[r] = ""; }
				break;
			}
			default: break; // SGR (m) and anything else leaves the text alone
		}
	}
}

/** Rows whose text moved up or down: a non-blank row of `before` that is gone from its row but shows at another row. */
export function shiftedRows(before, after) {
	let n = 0;
	for (let r = 0; r < before.length; r++) {
		const text = before[r];
		if (!text.trim() || after[r] === text) continue;
		if (after.includes(text)) n++;
	}
	return n;
}
