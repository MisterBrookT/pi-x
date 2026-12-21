/**
 * Adapted from Pi's official question-tool example (MIT).
 * Single choice with an optional custom answer.
 */

import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import {
	Editor,
	type EditorTheme,
	Key,
	matchesKey,
	Text,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { Type } from "typebox";


import { hostPart } from "../shared/host-services.ts";
import { QUESTION_OPEN, QUESTION_CLOSE, QUESTION_ANSWER, askQuestion, hideSpinner, sessionOf, keyChar, renderQuestion, type DisplayOption, type OptionWithDesc, type QuestionDetails, type Paint } from "../shared/ask-question.ts";
export { askQuestion, hideSpinner, keyChar, renderQuestion, QUESTION_OPEN, QUESTION_CLOSE, QUESTION_ANSWER };

/** What the Phi app lends this plugin (plugins/question/host.ts): brook's presence (offline picks the first option), the phone's
 *  open-question list and Settings page, and Phi's one-line tool summary. Plain Pi always waits for the click. */
export interface QuestionHost {
	brookOnline(now?: number): boolean;
	offlineNote(picked: string): string;
	markBrookMessage(): void;
	trackQuestion(q: { id: string; session?: string; question: string; context?: string; options: OptionWithDesc[]; questions?: Asked[]; answer(answer: string): void; cancel(): void }): () => void;
	registerSettings(): void;
	nativeCallText(name: string, args: unknown, theme: unknown): string;
}
/** Open pickers of this plugin instance, by tool call id, so a stopped turn closes its picker like Esc. */
const pickers = new Map<string, () => void>();

// Options with labels and optional descriptions
const OptionSchema = Type.Object({
	label: Type.String({ description: "Display label for the option" }),
	description: Type.Optional(Type.String({ description: "Optional description shown below label" })),
});

const OneQuestion = Type.Object({
	header: Type.String({ description: "Short tab label, 12 or fewer chars." }),
	question: Type.String({ description: "Single-sentence question shown to the user." }),
	context: Type.Optional(Type.String({ description: "2-5 lines shown above the question: the facts and what each choice changes." })),
	options: Type.Array(OptionSchema, { description: "2-3 mutually exclusive choices. Put the recommended one first and say why in its description. Do not add an \"Other\" option; the user can always type their own." }),
});

const QuestionParams = Type.Object({
	question: Type.Optional(Type.String({ description: "Single-sentence question shown to the user." })),
	context: Type.Optional(Type.String({ description: "2-5 lines shown above the question: the facts and what each choice changes." })),
	options: Type.Optional(Type.Array(OptionSchema, { description: "2-3 mutually exclusive choices. Put the recommended one first and say why in its description. Do not add an \"Other\" option; the user can always type their own." })),
	questions: Type.Optional(Type.Array(OneQuestion, { minItems: 1, maxItems: 3, description: "1-3 related questions answered together, instead of question/options." })),
});

export type Asked = { header: string; question: string; context?: string; options: OptionWithDesc[] };
/** Both call forms as one list. */
export function askedList(p: { question?: string; context?: string; options?: OptionWithDesc[]; questions?: Asked[] }): Asked[] {
	const ctx = (c?: string) => c?.trim() ? { context: c.trim().slice(0, 2000) } : {};
	if (p.questions?.length) return p.questions.slice(0, 4).map((q, i) => ({ header: q.header || `Q${i + 1}`, question: q.question, ...ctx(q.context ?? (i === 0 ? p.context : undefined)), options: q.options ?? [] }));
	return [{ header: "", question: p.question ?? "", ...ctx(p.context), options: p.options ?? [] }];
}

/** Several questions: a header strip (✓ for answered, current in accent), the current question, or the review page. */
export function renderMulti(state: { qs: Asked[]; answers: (string | undefined)[]; tab: number; selected: number; editMode: boolean; editorLines: string[] }, width: number, theme: Paint): string[] {
	const n = state.qs.length, tabs = [...state.qs.map((q, i) => (state.answers[i] ? "✓ " : "") + q.header), "Submit"];
	const strip = "  " + tabs.map((t, i) => i === state.tab ? theme.fg("accent", theme.bold(t)) : theme.fg("dim", t)).join(theme.fg("dim", "   "));
	if (state.tab < n) {
		const q = state.qs[state.tab];
		const body = renderQuestion({ question: q.question, context: q.context, options: [...q.options, { label: "Something else", description: "Type your own answer", isOther: true }], selected: state.selected, editMode: state.editMode, editorLines: state.editorLines }, width, theme);
		body[body.length - 2] = "  " + theme.fg("dim", state.editMode ? "enter to save   esc to go back" : `↑↓ to move   1–${q.options.length + 1} or enter to choose   ←→ questions   esc to cancel`);
		return ["", strip, ...body];
	}
	const lines = ["", strip, ""];
	state.qs.forEach((q, i) => lines.push("  " + theme.fg("muted", q.header + ": ") + (state.answers[i] ? theme.fg("text", state.answers[i]!) : theme.fg("warning", "not answered"))));
	const left = state.answers.filter(a => !a).length;
	lines.push("", "  " + theme.fg("dim", left ? `${left} left   ←→ questions   esc to cancel` : "enter to submit   ←→ questions   esc to cancel"), "");
	return lines.map(l => wrapTextWithAnsi(l, Math.max(20, width))[0] ?? "");
}

/** A phone answer for several questions: a JSON array of strings, one per question. */
export function parseMultiAnswer(raw: string, n: number): string[] | undefined {
	try { const a = JSON.parse(raw); return Array.isArray(a) && a.length === n && a.every(x => typeof x === "string" && x.trim()) ? a.map((x: string) => x.trim()) : undefined; } catch { return undefined; }
}

/** Pi's call line: the tool name, then the question (or the headers of several). */
const callLine = (args: Parameters<typeof askedList>[0], theme: Theme): string => {
	const detail = String(args?.question ?? (Array.isArray(args?.questions) ? args.questions.map((q) => q?.header || q?.question).filter(Boolean).join(", ") : "")).replace(/\s+/g, " ").trim().slice(0, 120);
	return theme.fg("toolTitle", theme.bold("question")) + (detail ? " " + theme.fg("accent", detail) : "");
};

export default function question(pi: ExtensionAPI) {
	// brook 11-11: his own typing on the Mac marks him online for every session; agent/injected input ("extension") does not.
	const host = () => hostPart<QuestionHost>(pi, "question");
	pi.on?.("input", (event) => { if (event?.source === "interactive") host().markBrookMessage?.(); return { action: "continue" as const }; });
	// Phi behavior settings (question auto-pick, idle close, 4u checks): phone Settings > Behavior, or "knobs" in ~/.phi/config.json by hand.
	// The host may load after this plugin: ask again at each session start.
	host().registerSettings?.();
	pi.on?.("session_start", () => { host().registerSettings?.(); });
	pi.registerTool({
		name: "question",
		label: "Question",
		description: "Ask the user 1-3 short questions, and wait for the answer.",
		promptSnippet: "Ask the user to pick from options instead of asking in prose",
		promptGuidelines: [
			"When you need the user to decide something, call question instead of asking in your reply.",
		],
		parameters: QuestionParams,
		executionMode: "sequential",

		async execute(_toolCallId, rawParams, _signal, _onUpdate, ctx) {
			// brook 11-17: Stop (phone or a forced reload) aborts the turn; the open picker must close like Esc, or the turn never ends.
			_signal?.addEventListener?.("abort", () => pickers.get(_toolCallId)?.(), { once: true });
			const qs = askedList(rawParams);
			if (qs.length > 1) return askMany(pi, _toolCallId, qs, ctx);
			const params = { question: qs[0].question, context: qs[0].context, options: qs[0].options };
			if (ctx.mode !== "tui") {
				return {
					content: [{ type: "text", text: "Error: UI not available (running in non-interactive mode)" }],
					details: {
						question: params.question,
						options: params.options.map((o) => o.label),
						answer: null,
					} as QuestionDetails,
				};
			}

			if (params.options.length === 0) {
				return {
					content: [{ type: "text", text: "Error: No options provided" }],
					details: { question: params.question, options: [], answer: null } as QuestionDetails,
				};
			}

			// The picker's own close, kept for Stop (Pi's custom UI has no abort signal).
			let closePicker: (() => void) | undefined;
			const ui = Object.create(ctx.ui);
			ui.custom = (factory: Parameters<ExtensionContext["ui"]["custom"]>[0], options?: Parameters<ExtensionContext["ui"]["custom"]>[1]) => ctx.ui.custom((tui, theme, kb, done) => { closePicker = () => done(null); return factory(tui, theme, kb, done); }, options);
			pickers.set(_toolCallId, () => closePicker?.());
			const { result, offline } = await askQuestion(pi.events, _toolCallId, params, Object.create(ctx, { ui: { value: ui } }) as typeof ctx).finally(() => pickers.delete(_toolCallId));
			// Build simple options list for details
			const simpleOptions = params.options.map((o) => o.label);

			if (offline && result) {
				return {
					content: [{ type: "text", text: `${host().offlineNote?.(result.answer) ?? `Offline: selected ${result.answer}`}. Go ahead with it, and tell the user plainly that you chose it, so they can override it.` }],
					details: { question: params.question, options: simpleOptions, answer: result.answer, wasCustom: false, offline: true } as QuestionDetails,
				};
			}

			if (!result) {
				return {
					content: [{ type: "text", text: "User cancelled the selection" }],
					details: { question: params.question, options: simpleOptions, answer: null } as QuestionDetails,
				};
			}

			if (result.wasCustom) {
				return {
					content: [{ type: "text", text: `User wrote: ${result.answer}` }],
					details: {
						question: params.question,
						options: simpleOptions,
						answer: result.answer,
						wasCustom: true,
					} as QuestionDetails,
				};
			}
			return {
				content: [{ type: "text", text: `User selected: ${result.index}. ${result.answer}` }],
				details: {
					question: params.question,
					options: simpleOptions,
					answer: result.answer,
					wasCustom: false,
				} as QuestionDetails,
			};
		},

		// brook 11-17: Pi's call line, `question <question>`; the picker below shows the options.
		renderCall(args, theme) { return new Text(host().nativeCallText?.("question", args, theme) ?? callLine(args, theme), 0, 0); },

		renderResult(result, _options, theme, _context) {
			const answers = result.details as { many?: { header: string; answer: string }[] | null; offline?: boolean } | undefined;
			const many = answers?.many;
			if (many) return new Text(answers?.offline ? theme.fg("warning", "brook offline, picked: ") + theme.fg("accent", many.map(m => `${m.header} ${m.answer}`).join(", ")) : theme.fg("accent", many.map(m => `${m.header}: ${m.answer}`).join(", ")), 0, 0);
			if (many === null) return new Text(theme.fg("warning", "Cancelled"), 0, 0);
			const details = result.details as QuestionDetails | undefined;
			if (!details) {
				const text = result.content[0];
				return new Text(text?.type === "text" ? text.text : "", 0, 0);
			}

			if (details.answer === null) {
				return new Text(theme.fg("warning", "Cancelled"), 0, 0);
			}

			if (details.wasCustom) {
				return new Text(
					theme.fg("muted", "(wrote) ") + theme.fg("accent", details.answer),
					0,
					0,
				);
			}
			if (details.offline) return new Text(theme.fg("warning", "brook offline (no message in 30 min), picked ") + theme.fg("accent", `1. ${details.answer}`), 0, 0);
			const idx = details.options.indexOf(details.answer) + 1;
			const display = idx > 0 ? `${idx}. ${details.answer}` : details.answer;
			return new Text(theme.fg("accent", display), 0, 0);
		},
	});
}


async function askMany(pi: ExtensionAPI, id: string, qs: Asked[], ctx: any) {
	const headers = qs.map(q => q.header);
	if (ctx.mode !== "tui") return { content: [{ type: "text" as const, text: "Error: UI not available (running in non-interactive mode)" }], details: { many: null, headers } };
	const bad = qs.findIndex(q => !q.options.length);
	if (bad >= 0) return { content: [{ type: "text" as const, text: `Error: question ${bad + 1} has no options` }], details: { many: null, headers } };
	let finish: ((v: string[] | null) => void) | undefined, remote: string[] | undefined;
	let dismissed = false;
	const off = pi.events.on(QUESTION_ANSWER, (data: unknown) => {
		const a = data as { id?: string; answer?: string };
		if (a?.id !== id || typeof a.answer !== "string") return;
		const v = parseMultiAnswer(a.answer, qs.length); if (!v) return;
		remote = v; finish?.(v);
	});
	// brook 11-11: offline (no message in 30 min) takes each first option at once; online waits for his click.
	const host = hostPart<QuestionHost>(pi, "question");
	const offline = host.brookOnline?.() === false;
	if (offline) { remote = qs.map(q => q.options[0].label); try { ctx.ui?.notify?.(host.offlineNote?.(remote.join(", ")) ?? `Offline: selected ${remote.join(", ")}`, "info"); } catch {} }
	// Registered while the picker is open, so the phone card survives a reload / reconnect and phone Stop cancels it.
	pickers.set(id, () => { dismissed = true; finish?.(null); });
	const untrack = offline ? () => {} : host.trackQuestion?.({ id, session: sessionOf(ctx), question: qs[0].question, ...(qs[0].context ? { context: qs[0].context } : {}), options: qs[0].options, questions: qs,
		answer: (raw: string) => { const v = parseMultiAnswer(raw, qs.length); if (v) { remote = v; finish?.(v); } }, cancel: () => { dismissed = true; finish?.(null); } });
	if (!offline) pi.events.emit(QUESTION_OPEN, { id, question: qs[0].question, context: qs[0].context, options: qs[0].options, questions: qs });
	const quiet = hideSpinner(ctx);
	const result = remote ?? await ctx.ui.custom((tui: any, theme: any, _kb: any, done: (v: string[] | null) => void) => {
		finish = done;
		if (remote) queueMicrotask(() => done(remote!));
		else if (dismissed) queueMicrotask(() => done(null));
		const answers: (string | undefined)[] = qs.map(() => undefined);
		let tab = 0, selected = 0, editMode = false, cached: string[] | undefined, cachedW = -1;
		const editor = new Editor(tui, { borderColor: (s: string) => theme.fg("accent", s), selectList: { selectedPrefix: (t: string) => theme.fg("accent", t), selectedText: (t: string) => theme.fg("accent", t), description: (t: string) => theme.fg("muted", t), scrollInfo: (t: string) => theme.fg("dim", t), noMatch: (t: string) => theme.fg("warning", t) } });
		const refresh = () => { cached = undefined; tui.requestRender(); };
		const go = (t: number) => { tab = Math.max(0, Math.min(qs.length, t)); const q = qs[tab]; selected = q ? Math.max(0, q.options.findIndex(o => o.label === answers[tab])) : 0; editMode = false; editor.setText(""); refresh(); };
		const pick = (v: string) => { answers[tab] = v; const next = answers.findIndex((a, i) => !a && i > tab); go(next >= 0 ? next : qs.length); };
		editor.onSubmit = (v: string) => { const t = v.trim(); if (t) pick(t); else { editMode = false; refresh(); } };
		return {
			render(w: number) { if (cached && cachedW === w) return cached; cachedW = w; return cached = renderMulti({ qs, answers, tab, selected, editMode, editorLines: editMode ? editor.render(Math.max(1, w - 6)) : [] }, w, theme); },
			invalidate() { cached = undefined; },
			handleInput(data: string) {
				if (editMode) { if (matchesKey(data, Key.escape)) { editMode = false; editor.setText(""); refresh(); } else { editor.handleInput(data); refresh(); } return; }
				if (matchesKey(data, Key.escape)) return done(null);
				if (matchesKey(data, Key.left)) return go(tab - 1);
				if (matchesKey(data, Key.right)) return go(tab + 1);
				if (tab === qs.length) { if (matchesKey(data, Key.enter) && answers.every(Boolean)) done(answers as string[]); return; }
				const all = qs[tab].options.length + 1, ch = keyChar(data);
				if (matchesKey(data, Key.up) || ch === "k") { selected = Math.max(0, selected - 1); return refresh(); }
				if (matchesKey(data, Key.down) || ch === "j") { selected = Math.min(all - 1, selected + 1); return refresh(); }
				const digit = /^[1-9]$/.test(ch) ? Number(ch) - 1 : -1;
				if (digit >= 0 && digit < all) selected = digit;
				if (matchesKey(data, Key.tab)) selected = all - 1;
				if (digit >= 0 && digit < all || matchesKey(data, Key.tab) || matchesKey(data, Key.enter)) {
					if (selected === all - 1) { editMode = true; refresh(); } else pick(qs[tab].options[selected].label);
				}
			},
		};
	});
	quiet();
	off(); untrack?.(); pickers.delete(id);
	try { if (!offline) pi.events.emit(QUESTION_CLOSE, { id, answer: result?.map((a: string, i: number) => qs.length > 1 ? `${qs[i].header}: ${a}` : a).join("; ") }); } catch { /* stale bus after a /reload */ }
	if (!result) return { content: [{ type: "text" as const, text: "User cancelled the questions" }], details: { many: null, headers } };
	const many = qs.map((q, i) => ({ header: q.header, answer: result[i] }));
	const lines = many.map((m, i) => `${m.header}: ${m.answer}${qs[i].options.some(o => o.label === m.answer) ? "" : " (wrote)"}`).join("\n");
	const text = offline ? `brook is offline (no message in 30 min): picked each first option:\n${lines}\nGo ahead, and tell the user plainly that you chose them, so they can override them.` : `User answered:\n${lines}`;
	return { content: [{ type: "text" as const, text }], details: { many, headers, ...(offline ? { offline: true } : {}) } };
}
