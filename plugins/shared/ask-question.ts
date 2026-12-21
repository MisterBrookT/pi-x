/**
 * The one question picker (brook 11-11: memory asks "should just as a normal question"): the question tool and the
 * remember asks through askQuestion. Lives in core because plugins never import plugins.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Editor, type EditorTheme, Key, matchesKey, Text, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { hostPart } from "./host-services.ts";

export const QUESTION_OPEN = "phi:question:open";
export const QUESTION_CLOSE = "phi:question:close";
export const QUESTION_ANSWER = "phi:question:answer";
interface QuestionHost {
	brookOnline(now: number): boolean;
	offlineNote(label: string): string;
	trackQuestion(question: { id: string; session?: string; question: string; context?: string; options: OptionWithDesc[]; answer(answer: string): void; cancel(): void }): () => void;
}

export interface OptionWithDesc {
	label: string;
	description?: string;
}

export type DisplayOption = OptionWithDesc & { isOther?: boolean };

export interface QuestionDetails {
	question: string;
	options: string[];
	answer: string | null;
	wasCustom?: boolean;
	/** brook was offline (no message in 30 min); the first (recommended) option was picked at once. */
	offline?: boolean;
}

/** The printable character a key sends, also under the Kitty keyboard protocol (CSI code u). */
export const keyChar = (data: string) => { const m = /^\x1b\[(\d+)u$/.exec(data); return m ? String.fromCodePoint(Number(m[1])) : data; };

export type Paint = { fg: (color: any, text: string) => string; bold: (text: string) => string };

/** Codex-style picker: quiet header, numbered options with descriptions in an aligned column
 * (or below when narrow), › on the current one, and a one-line key hint. No borders. */
export function renderQuestion(state: { question: string; context?: string; options: DisplayOption[]; selected: number; editMode: boolean; editorLines: string[] }, width: number, theme: Paint): string[] {
	const w = Math.max(20, width), lines: string[] = [];
	const wrap = (indent: string, text: string, first = indent) => wrapTextWithAnsi(text, Math.max(1, w - visibleWidth(indent))).forEach((l, i) => lines.push((i ? indent : first) + l));
	lines.push("");
	if (state.context) {
		// Light markdown: keep line breaks and bullets, drop ** and ` marks; at most 8 lines so the picker stays short.
		const ctx = state.context.replace(/\*\*|__|`/g, "").split("\n").map(l => l.replace(/^\s*[-*]\s+/, "• ").replace(/^#+\s*/, ""));
		const before = lines.length;
		for (const l of ctx) l.trim() ? wrap(l.startsWith("• ") ? "    " : "  ", theme.fg("muted", l), "  ") : lines.push("");
		if (lines.length - before > 8) lines.splice(before + 7, lines.length - before - 7, "  " + theme.fg("dim", "…"));
		lines.push("");
	}
	wrap("  ", theme.fg("dim", "Question"));
	wrap("  ", theme.bold(state.question));
	lines.push("");
	const labels = state.options.map((o, i) => `${i + 1}. ${o.label}`);
	const col = Math.max(...labels.map(l => visibleWidth(l))) + 2;
	const inline = 4 + col + 24 <= w;
	state.options.forEach((o, i) => {
		const on = i === state.selected;
		const mark = on ? theme.fg("accent", "› ") : "  ";
		const label = on ? theme.fg("accent", theme.bold(labels[i])) : theme.fg("text", labels[i]);
		if (o.description && inline) {
			const pad = " ".repeat(col - visibleWidth(labels[i]));
			wrap(" ".repeat(4 + col), theme.fg("muted", o.description), "  " + mark + label + pad);
		} else {
			wrap("    ", label, "  " + mark);
			if (o.description) wrap("       ", theme.fg("muted", o.description));
		}
	});
	if (state.editMode) {
		lines.push("");
		for (const l of state.editorLines) lines.push("    " + l);
	}
	lines.push("");
	const n = state.options.length;
	wrap("  ", theme.fg("dim", state.editMode ? "enter to send   esc to go back" : `↑↓ to move   1–${n} or enter to choose   tab to type   esc to cancel`));
	lines.push("");
	return lines;
}

/** One question in the normal picker (Mac) and the phone card, first answer wins. brook 11-11: foryou
 * remember reuses it, so every ask offers the options plus a typed "Something else".
 * brook 11-11: online (a message in the last 30 min) waits for his click, no timeout; offline takes offlinePick
 * (0-based, default the first option) at once and says so. null always waits. */
function notifyOffline(ctx: ExtensionContext, host: Partial<QuestionHost>, label: string) {
	try { ctx?.ui?.notify?.(host.offlineNote?.(label) ?? `Offline: selected ${label}`, "info"); } catch {}
}

export async function askQuestion(events: ExtensionAPI["events"], _toolCallId: string, params: { question: string; context?: string; options: OptionWithDesc[] }, ctx: ExtensionContext, offlinePick: number | null = 0, now = Date.now()): Promise<{ result: { answer: string; wasCustom: boolean; index?: number } | null | undefined; offline: boolean }> {
	const pi = { events };
	const host = hostPart<QuestionHost>(pi, "question");
	const auto = offlinePick === null ? undefined : params.options[offlinePick];
	if (auto && host.brookOnline?.(now) === false) {
		notifyOffline(ctx, host, auto.label);
		return { result: { answer: auto.label, wasCustom: false, index: offlinePick! + 1 }, offline: true };
	}
	const allOptions: DisplayOption[] = [...params.options, { label: "Something else", description: "Type your own answer", isOther: true }];

	// Phone side (Phi Remote): the same question can be answered remotely; first answer wins.
	let finish: ((value: { answer: string; wasCustom: boolean; index?: number } | null) => void) | undefined;
	let remoteAnswer: { answer: string; wasCustom: boolean; index?: number } | undefined;
	const offAnswer = pi.events.on(QUESTION_ANSWER, (data: unknown) => {
		const a = data as { id?: string; answer?: string };
		if (a?.id !== _toolCallId || typeof a.answer !== "string" || !a.answer.trim()) return;
		const i = params.options.findIndex((o) => o.label === a.answer);
		remoteAnswer = i >= 0 ? { answer: a.answer, wasCustom: false, index: i + 1 } : { answer: a.answer.trim(), wasCustom: true };
		finish?.(remoteAnswer);
	});
	// Cancelled from outside (phone Stop) before the picker drew.
	let dismissed = false;
	const take = (answer: string) => {
		if (!answer.trim()) return;
		const i = params.options.findIndex((o) => o.label === answer);
		remoteAnswer = i >= 0 ? { answer, wasCustom: false, index: i + 1 } : { answer: answer.trim(), wasCustom: true };
		finish?.(remoteAnswer);
	};
	const untrack = host.trackQuestion?.({ id: _toolCallId, session: sessionOf(ctx), question: params.question, ...(params.context ? { context: params.context } : {}), options: params.options, answer: take, cancel: () => { dismissed = true; finish?.(null); } });
	pi.events.emit(QUESTION_OPEN, { id: _toolCallId, question: params.question, context: params.context, options: params.options });

	// The working spinner above the picker animates ~12x/s; once it scrolls above the screen every frame forces a full redraw (flicker). Hide it while asking.
	const quiet = hideSpinner(ctx);
	const result = remoteAnswer ?? await ctx.ui.custom<{ answer: string; wasCustom: boolean; index?: number } | null>(
		(tui, theme, _kb, done) => {
			finish = done;
			if (remoteAnswer) queueMicrotask(() => done(remoteAnswer!));
			else if (dismissed) queueMicrotask(() => done(null));
			let optionIndex = 0;
			let editMode = false;
			let cachedLines: string[] | undefined;

			const editorTheme: EditorTheme = {
				borderColor: (s) => theme.fg("accent", s),
				selectList: {
					selectedPrefix: (t) => theme.fg("accent", t),
					selectedText: (t) => theme.fg("accent", t),
					description: (t) => theme.fg("muted", t),
					scrollInfo: (t) => theme.fg("dim", t),
					noMatch: (t) => theme.fg("warning", t),
				},
			};
			const editor = new Editor(tui, editorTheme);

			editor.onSubmit = (value) => {
				const trimmed = value.trim();
				if (trimmed) {
					done({ answer: trimmed, wasCustom: true });
				} else {
					editMode = false;
					editor.setText("");
					refresh();
				}
			};

			function refresh() {
				cachedLines = undefined;
				tui.requestRender();
			}

			function handleInput(data: string) {
				if (editMode) {
					if (matchesKey(data, Key.escape)) {
						editMode = false;
						editor.setText("");
						refresh();
						return;
					}
					editor.handleInput(data);
					refresh();
					return;
				}

				const ch = keyChar(data);
				if (matchesKey(data, Key.up) || ch === "k") {
					optionIndex = Math.max(0, optionIndex - 1);
					refresh();
					return;
				}
				if (matchesKey(data, Key.down) || ch === "j") {
					optionIndex = Math.min(allOptions.length - 1, optionIndex + 1);
					refresh();
					return;
				}

				const digit = /^[1-9]$/.test(ch) ? Number(ch) - 1 : -1;
				if (digit >= 0 && digit < allOptions.length) optionIndex = digit;
				if (matchesKey(data, Key.tab)) optionIndex = allOptions.length - 1;
				if (digit >= 0 && digit < allOptions.length || matchesKey(data, Key.tab) || matchesKey(data, Key.enter)) {
					const selected = allOptions[optionIndex];
					if (selected.isOther) {
						editMode = true;
						refresh();
					} else {
						done({ answer: selected.label, wasCustom: false, index: optionIndex + 1 });
					}
					return;
				}

				if (matchesKey(data, Key.escape)) {
					done(null);
				}
			}

			let cachedWidth = -1;
			function render(width: number): string[] {
				// The terminal can shrink while the dialog is open; lines cached at the old width would overflow.
				if (cachedLines && cachedWidth === width) return cachedLines;
				cachedWidth = width;
				cachedLines = renderQuestion({ question: params.question, context: params.context, options: allOptions, selected: optionIndex, editMode, editorLines: editMode ? editor.render(Math.max(1, width - 6)) : [] }, width, theme);
				return cachedLines;
			}

			return {
				render,
				invalidate: () => {
					cachedLines = undefined;
				},
				handleInput,
			};
		},
	);

	quiet();
	offAnswer(); untrack?.();
	// After a /reload the picker outlives its extension instance, whose bus is stale: closing must not throw.
	try { pi.events.emit(QUESTION_CLOSE, { id: _toolCallId, answer: result?.answer }); } catch {}
	return { result, offline: false };
}

/** The Pi session a picker belongs to. */
export function sessionOf(ctx: any): string | undefined { try { return ctx?.sessionManager?.getSessionId?.() || undefined; } catch { return undefined; } }

/** Hide the working loader while a picker is open; returns the restore. */
export function hideSpinner(ctx: any): () => void {
	try { ctx.ui?.setWorkingVisible?.(false); } catch {}
	return () => { try { ctx.ui?.setWorkingVisible?.(true); } catch {} };
}
