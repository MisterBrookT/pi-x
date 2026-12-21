/**
 * /btw: a side chat over the Pi window while the job keeps running (brook 11-02, like Claude Code's /btw).
 * Each /btw forks the session's model context at that moment (the full conversation, plus the reply being written),
 * talks multi-turn with read-only tools, and is thrown away on Esc. It never writes to the session or its context.
 */
import { guardAsync, hostPart } from "../shared/host-services.ts";
import { tickSubscribe, tickUnsubscribe } from "../shared/screen-tick.ts";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { convertToLlm, createReadOnlyTools } from "@earendil-works/pi-coding-agent";
import { Editor, Key, matchesKey } from "@earendil-works/pi-tui";
import { BTW_NOTE, BTW_NOTES, MOUSE_OFF, MOUSE_ON, wheel, bodyLines, forkMessages, layout, runTurn, saveNotes, scrollBy, type Line, type Scroll } from "./btw.ts";

// The side chat shows a live clock/progress; once a second is enough for a human-visible tick.
const REPAINT_MS = 1000;
export default function (pi: ExtensionAPI) {
	const quiet = (fn: () => Promise<void>) => guardAsync(fn, pi);
	let open = false, working = false, tool = "", live = "", idle: (() => boolean) | undefined;
	pi.on("agent_start", (_e, ctx) => { working = true; idle = () => ctx.isIdle(); });
	pi.on("agent_end", () => { working = false; tool = ""; live = ""; });
	pi.on("tool_execution_start", (e: any) => { tool = e?.toolName ?? ""; });
	pi.on("tool_execution_end", () => { tool = ""; });
	// The reply being written now is not in the session yet; the fork should still see it.
	pi.on("message_update", (e: any) => { if (e?.message?.role === "assistant") live = (e.message.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n"); });
	pi.on("message_end", () => { live = ""; });
	const jobLine = () => {
		const q = { status: hostPart<{ screenStatusText(): string }>(pi, "btw").screenStatusText?.() };
		const busy = idle ? !idle() : working;
		return `job: ${busy ? `Working${tool ? ` (${tool})` : ""}` : "idle"}${q.status ? `  ${q.status}` : ""}${busy ? "   (Esc ends this and shows it)" : ""}`;
	};

	pi.registerCommand("btw", {
		description: "Side chat: a fork of the job at this point, while it keeps running (Esc ends it; nothing reaches the session)",
		handler: async (args, ctx) => {
			if (!ctx.hasUI || open) return;
			if (typeof (ctx as any).isIdle === "function") idle = () => (ctx as any).isIdle();
			open = true;
			const ac = new AbortController();
			// The fork, taken now. Everything below works on these copies; the session is only read.
			const fork = forkMessages(convertToLlm(ctx.sessionManager.buildSessionProjection().messages), live);
			// A short prompt of its own: the job's full prompt was refused by the OAuth provider for this side call (400, 11-03).
			// The job's knowledge comes through the forked conversation, not the prompt.
			const systemPrompt = `You are a coding assistant. Working directory: ${ctx.cwd}.` + BTW_NOTE;
			const tools = createReadOnlyTools(ctx.cwd);
			const lines: Line[] = [];
			try {
				await ctx.ui.custom<void>((tui, theme, _kb, done) => {
					const editor = new Editor(tui, { borderColor: (s: string) => theme.fg("warning", s), selectList: { selectedPrefix: (t: string) => t, selectedText: (t: string) => t, description: (t: string) => t, scrollInfo: (t: string) => t, noMatch: (t: string) => t } });
					let busy = false, note = "", scroll: Scroll = { top: 0, follow: true }, room = 10, total = 0;
					tickSubscribe("btw", { ms: REPAINT_MS, tui }); // brook 11-20 (one spinner): the shared screen tick, no own interval
					// Regular mode: the terminal owns the wheel, so ask it for wheel reports while the side chat is open (fullscreen routes them to handleMouse).
					const regular = !(tui as any).mode || (tui as any).mode !== "fullscreen";
					if (regular) (tui as any).terminal?.write?.(MOUSE_ON);
					const paint = { bar: (s: string) => theme.bg("toolPendingBg", theme.fg("warning", s)), q: (s: string) => theme.fg("accent", s), dim: (s: string) => theme.fg("dim", s) };
					const ask = async (q: string) => {
						busy = true; lines.push({ kind: "q", text: q }); let a: Line | undefined; scroll = { top: 0, follow: true }; tui.requestRender();
						try {
							const model = ctx.model; if (!model) throw new Error("no model selected");
							await runTurn(fork, q, {
								stream: (messages) => ctx.modelRegistry.streamSimple(model, { systemPrompt, messages, tools: tools as any }, { sessionId: ctx.sessionManager.getSessionId(), signal: ac.signal } as any) as any,
								tools: tools as any, signal: ac.signal,
								onDelta: (d) => { if (!a) lines.push(a = { kind: "a", text: "" }); a.text += d; tui.requestRender(); },
								onLine: (l) => { lines.push(l); a = undefined; tui.requestRender(); },
							});
						} catch (e) { if (!ac.signal.aborted) lines.push({ kind: "error", text: `(failed: ${(e as Error).message})` }); }
						busy = false; tui.requestRender();
					};
					editor.onSubmit = (v) => { const q = v.trim(); if (!q || busy) return; editor.setText(""); void quiet(() => ask(q)); };
					const move = (d: number) => { scroll = scrollBy(scroll, d, total, room); tui.requestRender(); };
					const first = String(args ?? "").trim();
					if (first) void quiet(() => ask(first));
					return {
						focused: false,
						render(width: number) {
							editor.focused = (this as any).focused;
							const input = editor.render(width - 7).map((l: string, i: number) => (i === 1 ? theme.fg("warning", " btw › ") : theme.fg("warning", " ──────")) + l);
							const body = bodyLines(lines, width, paint); total = body.length;
							const r = layout({ width, rows: tui.terminal.rows, body, input, job: jobLine(), note, scroll, paint }); room = r.room;
							return r.lines;
						},
						handleMouse(e: any) { if (e.type !== "wheel") return undefined; move(e.wheelDelta ?? 0); return { handled: true }; },
						handleInput(data: string) {
							const w = wheel(data); if (w !== undefined) { if (w) move(w); return; }
							if (matchesKey(data, Key.escape)) { ac.abort(); done(); return; }
							if (matchesKey(data, Key.ctrl("s"))) { void quiet(() => saveNotes(lines, ctx.sessionManager.getSessionName?.() || ctx.sessionManager.getSessionId()).then(n => { note = n ? `saved to ~/.phi/btw-notes.md` : "nothing to save"; tui.requestRender(); })); return; }
							if (matchesKey(data, Key.pageUp)) return move(-(room - 2));
							if (matchesKey(data, Key.pageDown)) return move(room - 2);
							if (matchesKey(data, Key.ctrl("end")) || (matchesKey(data, Key.end) && !editor.getText())) { scroll = { top: 0, follow: true }; tui.requestRender(); return; }
							editor.handleInput(data); tui.requestRender();
						},
						invalidate() { editor.invalidate?.(); },
						dispose() { tickUnsubscribe("btw"); if (regular) (tui as any).terminal?.write?.(MOUSE_OFF); },
					} as any;
				}, { overlay: true, overlayOptions: { width: "100%", maxHeight: "100%", anchor: "top-left", margin: 0 } });
			} finally { ac.abort(); open = false; }
		},
	});
}
export { BTW_NOTES };
