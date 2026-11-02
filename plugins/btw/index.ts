/**
 * /btw: a side chat that covers the Pi window while the job keeps running underneath (brook 11-02, like Claude Code's /btw).
 * Its own model conversation with a read-only snapshot of the session; it writes nothing to the session or its context.
 * Esc returns to the job exactly where it was (the job view is never touched, only covered); /btw again brings the chat back.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Editor, Key, matchesKey, type Focusable } from "@earendil-works/pi-tui";
import { FOOTER_STATUS_QUERY } from "../core/footer-status.ts";
import { BTW_NOTES, jobContext, layout, saveNotes, sideMessages, systemPrompt, type Turn } from "./btw.ts";

export const BTW_STATE = Symbol.for("pix.btw");
type State = { turns: Turn[]; busy: boolean; open: boolean };

export default function (pi: ExtensionAPI) {
	const state: State = { turns: [], busy: false, open: false };
	(globalThis as any)[BTW_STATE] = state;
	let working = false, tool = "", live = "", idle: (() => boolean) | undefined;
	pi.on("agent_start", (_e, ctx) => { working = true; idle = () => ctx.isIdle(); });
	pi.on("agent_end", () => { working = false; tool = ""; live = ""; });
	// The reply being written now is not in the session yet; the side chat should still see it.
	pi.on("message_update", (e: any) => { if (e?.message?.role === "assistant") live = (e.message.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n"); });
	pi.on("message_end", () => { live = ""; });
	pi.on("tool_execution_start", (e: any) => { tool = e?.toolName ?? ""; });
	pi.on("tool_execution_end", () => { tool = ""; });
	pi.on("session_start", () => { state.turns = []; });
	const jobLine = () => {
		const q: { status?: string } = {}; pi.events.emit(FOOTER_STATUS_QUERY, q);
		const busy = idle ? !idle() : working;
		const s = busy ? `Working${tool ? ` (${tool})` : ""}` : "idle";
		return `job: ${s}${q.status ? `  ${q.status}` : ""}${busy ? "   (Esc to see it)" : ""}`;
	};

	async function ask(ctx: ExtensionContext, q: string, repaint: () => void) {
		const model = ctx.model;
		const turn: Turn = { q, a: "" };
		state.turns.push(turn); state.busy = true; repaint();
		try {
			if (!model) throw new Error("no model selected");
			const sys = systemPrompt(jobContext(ctx.sessionManager.getBranch()) + (live ? `\n\nASSISTANT (writing now, not finished):\n${live.slice(-8000)}` : ""), jobLine());
			const s = ctx.modelRegistry.streamSimple(model, { systemPrompt: sys, messages: sideMessages(state.turns.slice(0, -1), q) as any }, { sessionId: `btw-${ctx.sessionManager.getSessionId()}` } as any);
			for await (const ev of s as any) if (ev.type === "text_delta") { turn.a += ev.delta; repaint(); }
			const done = await (s as any).result();
			if (done?.stopReason === "error" || done?.errorMessage) throw new Error(done.errorMessage || "model error");
			if (!turn.a) turn.a = (done?.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n");
		} catch (e) { turn.error = true; turn.a = `(failed: ${(e as Error).message})`; }
		state.busy = false; repaint();
	}

	pi.registerCommand("btw", {
		description: "Side chat while the job keeps running (Esc back to the job; nothing reaches the session)",
		handler: async (args, ctx) => {
			if (!ctx.hasUI || state.open) return;
			if (typeof (ctx as any).isIdle === "function") idle = () => (ctx as any).isIdle();
			state.open = true;
			try {
				await ctx.ui.custom<void>((tui, theme, _kb, done) => {
					const editor = new Editor(tui, { borderColor: (s: string) => theme.fg("warning", s), selectList: { selectedPrefix: (t: string) => t, selectedText: (t: string) => t, description: (t: string) => t, scrollInfo: (t: string) => t, noMatch: (t: string) => t } });
					let back = 0, note = "", timer = setInterval(() => tui.requestRender(), 1000); timer.unref?.();
					const repaint = () => { back = 0; tui.requestRender(); };
					editor.onSubmit = (v) => { const q = v.trim(); if (!q || state.busy) return; editor.setText(""); void ask(ctx, q, repaint); };
					const paint = { bar: (s: string) => theme.bg("toolPendingBg", theme.fg("warning", s)), q: (s: string) => theme.fg("accent", s), dim: (s: string) => theme.fg("dim", s), accent: (s: string) => theme.fg("warning", s), border: (s: string) => theme.fg("warning", s) };
					const comp: any & Focusable = {
						focused: false,
						render(width: number) {
							editor.focused = comp.focused;
							const input = editor.render(width - 7).map((l: string, i: number) => (i === 1 ? theme.fg("warning", " btw › ") : theme.fg("warning", i === 0 ? " ──────" : " ──────")) + l);
							return layout({ width, rows: tui.terminal.rows, turns: state.turns, input, job: jobLine(), note, back, paint });
						},
						handleInput(data: string) {
							if (matchesKey(data, Key.escape)) { done(); return; }
							if (matchesKey(data, Key.ctrl("s"))) { void saveNotes(state.turns, ctx.sessionManager.getSessionName?.() || ctx.sessionManager.getSessionId()).then(n => { note = n ? `saved ${n} to ~/.pix/btw-notes.md` : "nothing to save"; tui.requestRender(); }); return; }
							if (matchesKey(data, Key.pageUp)) { back += 10; tui.requestRender(); return; }
							if (matchesKey(data, Key.pageDown)) { back = Math.max(0, back - 10); tui.requestRender(); return; }
							editor.handleInput(data); tui.requestRender();
						},
						invalidate() { editor.invalidate?.(); },
						dispose() { clearInterval(timer); },
					};
					const first = String(args ?? "").trim();
					if (first) void ask(ctx, first, repaint);
					return comp;
				}, { overlay: true, overlayOptions: { width: "100%", maxHeight: "100%", anchor: "top-left", margin: 0 } });
			} finally { state.open = false; }
		},
	});
}
export { BTW_NOTES };
