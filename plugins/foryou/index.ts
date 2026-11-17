import { quietly } from "../core/stale.ts";
import { setInjected } from "../core/injected-context.ts";
import { singleInterval } from "../core/single-timer.ts";
import { editorHasKeyboard } from "../core/editor-focus.ts";
import { setOrderedWidget } from "../core/widget-order.ts";
/**
 * The 4u coordinator: one Pi session (id "pix-foryou") that keeps brook's flat 4u list (brook 11-10).
 * One `foryou` tool: add, update, remove, list (+ remember). Behaviour text lives in 4u-prompt.md.
 * In every other session this extension does nothing.
 */
import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Box, Text, truncateToWidth } from "@earendil-works/pi-tui";
import { LOOP_MESSAGE, loopMessage, loopPromptSummary, quietSummary } from "../core/loop-message.ts";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { isKeyRelease, matchesKey } from "@earendil-works/pi-tui";
import { execFile } from "node:child_process";
import { lineMemory, memoryTarget, previewMemoryEdit, saveMemoryEdit } from "./proactive-memory.ts";
import { askBrook, declinedText, noUiText, typedText } from "./memory-ask.ts";
import { guardBashResult, guardToolCall } from "./memory-guard.ts";
import { addItem, listItems, removeItem, updateItem } from "./items.ts";
import { paths as proactivePaths } from "./proactive.ts";
import { summarizeTurn } from "./session-status.ts";
import { coordinatorContext, forYouSession, readOpen, trackTurn, type LiveSession } from "./proactive-store.ts";
import { registerHubPlugin } from "../core/hub-plugin.ts";
import { forYouHub, forYouRelayAllowed, setPendingDrop, shownStrip } from "./hub.ts";
import { expandForYou, withForYou } from "./foryou-mention.ts";
import { askPointers } from "../core/question-events.ts";
import { remoteDefaultPort, remoteTokenPath } from "../core/hub-paths.ts";
import { isBrookText, markBrookActive } from "../core/foryou-queue.ts";
import { dropLive, livePrompt, readLive, takeLive } from "./live-strip.ts";
import { CHIP_MARK, chipExpand, chipLabel, PREFILL_MARK } from "./card-prefill.ts";
import { setScreenPart } from "../core/screen-state.ts";
import { STRIP_RULE, stripRule, stripPartLines, forYouDetail, forYouLines, forYouOrder, forYouRows } from "./for-you-list.ts";
import { paths } from "./proactive.ts";
/** How long "removed, u undo" stays before the removal is written. */
export const UNDO_MS = 5_000;
export const FOLD_KEY = "ctrl+\\";
export { readFolded, toggleFolded } from "./for-you-list.ts";
import { readFolded, toggleFolded } from "./for-you-list.ts";
import { createLiveFocus, type LiveAction } from "./live-focus.ts";

const TOOL = "foryou";
/** The old tool name, kept one release as an alias (brook 11-10). */
const OLD_TOOL = "loops";

/** Live Pi sessions from the Remote hub; empty when it is not running. */
async function hubSessions(): Promise<LiveSession[]> {
	try {
		const token = readFileSync(remoteTokenPath, "utf8").trim();
		const res = await fetch(`http://127.0.0.1:${remoteDefaultPort}/api/sessions`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(1500) });
		return res.ok ? await res.json() : [];
	} catch { return []; }
}

export interface ForYouDeps { summarize?: typeof summarizeTurn; sessions?: () => Promise<LiveSession[]>; dir?: string; cardPollMs?: number; badge?: (waiting: boolean) => void }

/** Cmd+Shift+Y (Otty sends Cmd as super via the kitty keyboard protocol; plain Cmd+Y is Otty's Redo). */
export const CARD_KEY = "super+shift+y";
/** The hand icon on the 4u tab in Otty's sidebar while a card waits (like the phone). */
/** One line per card UI event in ~/.pix/proactive/card-ui.log, so a misbehaving card can be traced later. */
export function cardLog(dir: string | undefined, event: string, data: Record<string, unknown> = {}) {
	try { appendFileSync(join(dir ?? join(homedir(), ".pix", "proactive"), "card-ui.log"), JSON.stringify({ at: new Date().toISOString(), pid: process.pid, event, ...data }) + "\n"); } catch { /* logging never breaks the card */ }
}

export function ottyBadge(waiting: boolean, run: (cmd: string, args: string[]) => void = (c, a) => { try { execFile(c, a, () => {}); } catch { /* no otty */ } }, pane = process.env.OTTY_PANE_ID) {
	if (!pane) return;
	run("otty", ["pane", "badge", pane.startsWith("p_") ? pane : `p_${pane}`, ...(waiting ? ["--kind", "awaiting-input"] : ["--clear"])]);
}
// The 4u card re-checks the inbox every 4 s: new items show quickly without a file watch per session.
const CARD_POLL_MS = 4000;
const memoryDirOf = (dir?: string) => proactivePaths(dir).dir;

/** The cheap model for session status: the filter's model from config.json (cfg.statusModel overrides; "" turns it off). */
function statusModel(dir?: string): string | undefined {
	try { const c = JSON.parse(readFileSync(join(proactivePaths(dir).dir, "config.json"), "utf8")); return c.statusModel ?? c.model; } catch { return undefined; }
}

export default function (pi: ExtensionAPI, deps: ForYouDeps = {}) {
	// The phone side: the bell page, cards on the 4u session, and its /api/foryou routes.
	registerHubPlugin("foryou", forYouHub(), forYouRelayAllowed);
	const isCoordinator = (ctx: any) => ctx?.sessionManager?.getSessionId?.() === forYouSession.id;
	let isForYouProcess = false;
	const sessions = deps.sessions ?? hubSessions;

	// Memory gate, guard D (brook 11-05; 11-11 asked now): in every session, an agent's write to memory, rules,
	// AGENTS.md or about-me is asked as a Save / Don't save question first; no UI or Don't save blocks it.
	pi.on("tool_call", async (event: any, ctx: any) => {
		try { return await guardToolCall(event, { dir: memoryDirOf(deps.dir), cwd: ctx?.cwd ?? process.cwd(), by: ctx?.sessionManager?.getSessionName?.() || pi.getSessionName?.() || "a session", ctx, events: pi.events }); }
		catch { return { block: true, reason: "Not written: this targets brook's memory or rule files, and asking brook failed. Ask him in your reply; do not retry." }; }
	});
	// brook 11-10: any process a bash call runs (node, python…) that wrote those files is asked about (11-11), undone unless brook taps Save.
	pi.on("tool_result", async (event: any, ctx: any) => {
		try { return await guardBashResult(event, { dir: memoryDirOf(deps.dir), by: ctx?.sessionManager?.getSessionName?.() || pi.getSessionName?.() || "a session", ctx, events: pi.events }); }
		catch { return undefined; }
	});

	// brook 11-10: one tool, flat items. add / update / remove / list. 11-11: remember asks brook now as a normal question (Save / Don't save / his own words: not written, sent back).
	const say = (text: string) => ({ content: [{ type: "text" as const, text }], details: {} });
	const listText = () => listItems(deps.dir).map(i => `- ${i.id}  ${i.text}  (${i.source})`).join("\n") || "(empty)";
	const rememberFact = async (p: { target?: string; person?: string; add?: string[]; remove?: string[] }, ctx: any, id = "remember") => {
		const t = memoryTarget(p as any), dir = memoryDirOf(deps.dir), add = p.add ?? [], rm = p.remove ?? [];
		if (!t || !(add.length + rm.length)) return say("Nothing saved (target brook|4u|person with person=<name>, and lines to add or remove).");
		const by = ctx?.sessionManager?.getSessionName?.() || pi.getSessionName?.() || "4u";
		const c = previewMemoryEdit(dir, t, add, rm, by);
		if (!c) return say("Nothing to save: already there, or the lines to remove were not found.");
		const label = t === "index" ? "brook" : t === "4u" ? "4u" : `person ${t.slice("people/".length)}`;
		const lines = [...c.removed.map(l => `- ${l}`), ...c.added.map(l => `+ ${l}`)].join("\n");
		const a = await askBrook(ctx, { id, question: `${by} wants to remember this in ${label} memory. Save it?`, context: lines, events: pi.events });
		if (a.kind === "noui") return say(noUiText);
		if (a.kind === "typed") return say(typedText(id, a.text));
		if (a.kind === "no") return say(declinedText);
		saveMemoryEdit(dir, t, add, rm, by);
		return say(`Saved to ${label} memory:\n${lines}`);
	};
	const add = (p: { text?: string; source?: string; refs?: string[]; sourceKey?: string }) => { const it = addItem({ text: p.text ?? "", source: p.source ?? "", refs: p.refs, sourceKey: p.sourceKey }, deps.dir); return say(it ? `Added ${it.id}.` : "add needs text and source."); };
	const update = (id?: string, text?: string) => say(id && updateItem(id, text ?? "", deps.dir) ? `Updated ${id}.` : `No item ${id}, or empty text.`);
	const remove = (id?: string, why?: string) => say(id && removeItem(id, why ?? "", deps.dir) ? `Removed ${id}.` : `No item ${id}.`);
	const memoryParams = {
		target: Type.Optional(StringEnum(["brook", "4u", "person"] as const, { description: "remember: 4u (how you work with brook), brook (facts about him), person (with person=<name>)" })),
		person: Type.Optional(Type.String({ description: "remember, target=person: the person's name" })),
		add: Type.Optional(Type.Array(Type.String(), { description: "remember: short lasting facts to add" })),
		remove: Type.Optional(Type.Array(Type.String(), { description: "remember: exact lines no longer true" })),
	};
	pi.registerTool({
		name: TOOL,
		label: "4u",
		description: "brook's 4u list: one flat list of items (text + source). list: read it. add: text, source, refs. update: id, text. remove: id, why. remember: asks brook now (Save / Don't save) to add or remove memory lines; Save writes at once.",
		parameters: Type.Object({
			action: StringEnum(["list", "add", "update", "remove", "remember"] as const),
			id: Type.Optional(Type.String({ description: "update, remove: item id" })),
			text: Type.Optional(Type.String({ description: "add, update: one short line, who + what" })),
			source: Type.Optional(Type.String({ description: "add: where it came from, as in the forwarded message" })),
			sourceKey: Type.Optional(Type.String({ description: "add: the source key, as in the forwarded message" })),
			refs: Type.Optional(Type.Array(Type.String(), { description: "add: message ids" })),
			why: Type.Optional(Type.String({ description: "remove: why (handled by brook, by a session, not his)" })),
			...memoryParams,
		}),
		async execute(_id, p, _signal, _update, ctx) {
			if (p.action === "list") return say(listText());
			if (p.action === "remember") return rememberFact(p, ctx, _id);
			if (p.action === "add") return add(p);
			if (p.action === "update") return update(p.id, p.text);
			return remove(p.id, p.why);
		},
	});
	// One release only: the old loops tool maps onto foryou (brook 11-10).
	pi.registerTool({
		name: OLD_TOOL,
		label: "Loops (old)",
		description: "Old name of the foryou tool; use foryou. create = add, note/prepared = update, done/drop/finished = remove.",
		parameters: Type.Object({
			action: Type.String(),
			id: Type.Optional(Type.String()), title: Type.Optional(Type.String()), why: Type.Optional(Type.String()), source: Type.Optional(Type.String()),
			sourceKey: Type.Optional(Type.String()), refs: Type.Optional(Type.Array(Type.String())), text: Type.Optional(Type.String()), ...memoryParams,
		}),
		async execute(_id, p: any, _signal, _update, ctx) {
			const a = p.action;
			if (a === "list") return say(listText());
			if (a === "remember") return rememberFact(p, ctx, _id);
			if (a === "create") return add({ text: p.title ?? p.text, source: p.source, refs: p.refs, sourceKey: p.sourceKey });
			if (a === "note" || a === "prepared") return update(p.id, p.text);
			if (a === "done" || a === "drop" || a === "finished") return remove(p.id, p.text ?? a);
			return say(`loops action "${a}" no longer exists. Use the foryou tool: add, update, remove, list.`);
		},
	});

	const apply = (ctx: any) => {
		const active = new Set(pi.getActiveTools());
		for (const t of [TOOL, OLD_TOOL]) if (isCoordinator(ctx)) active.add(t); else active.delete(t);
		active.delete("memory"); active.delete("job");
		pi.setActiveTools([...active]);
	};
	// The strip is the only 4u UI (brook 11-10): a flat list above the input; Enter puts a row's text in the input, × removes it.
	let timer: ReturnType<typeof setInterval> | undefined, badged: boolean | undefined;
	let savedDraft = "";
	// The pick takes the input for now; an unsent draft comes back once he sends it.
	const putInInput = (ctx: any, text: string) => { const d = ctx.ui.getEditorText?.() ?? ""; savedDraft = d && !d.startsWith(PREFILL_MARK) && !d.startsWith(CHIP_MARK) ? d : savedDraft; ctx.ui.setEditorText(text); };
	const removeRow = (id: string) => { if (!dropLive(id, deps.dir)) removeItem(id, "brook ×", deps.dir); };
	// Focus stays in the existing strip; nothing changes size.
	let liveShown = "", liveContext: ExtensionContext | undefined, removeLiveInput: (() => void) | undefined;
	// d / Backspace removes a row at once on screen; the store changes after UNDO_MS unless u brings it back.
	let pending: { ids: string[]; timer: ReturnType<typeof setTimeout> } | undefined;
	const visibleRows = () => forYouOrder(forYouRows(deps.dir).filter(r => !pending?.ids.includes(r.id)));
	const commitRemove = () => {
		const p = pending; if (!p) return;
		clearTimeout(p.timer); pending = undefined; setPendingDrop([], deps.dir);
		// Dropped, never erased: a live ask goes to live-dropped.jsonl; a card is dismissed (logged, restoreItem brings it back).
		for (const id of p.ids) removeRow(id);
		cardLog(deps.dir, "dropped", { ids: p.ids });
		if (liveContext) liveWidget(liveContext);
	};
	const liveWidget = (ctx: any) => {
		const rows = visibleRows(), selected = liveFocus.selectedId;
		const part = shownStrip(deps.dir);
		setScreenPart("foryou", part);
		const detail = liveFocus.detailId ? forYouDetail(liveFocus.detailId, deps.dir) : undefined;
		// At rest the Mac draws the same foryou part the phone gets; choosing (a selection) opens the Mac-only popup.
		const body = detail ?? (rows.some(x => x.id === selected) ? forYouLines(rows, selected, false, !!pending, Date.now(), liveFocus.marked, liveFocus.confirming?.length) : stripPartLines(part, !!pending)), lines = body && [STRIP_RULE, ...body], key = JSON.stringify(lines ?? null);
		if (key === liveShown || (!liveShown && !lines)) return;
		liveShown = key;
		// A component, so the rule spans the full pane width like the input box line (brook 11-05).
		setOrderedWidget(ctx.ui, "foryou-live", body ? () => ({ render: (w: number) => [stripRule(w), ...body.map(l => truncateToWidth(l, w))], invalidate() {} }) : undefined);
	};
	const actLive = (id: string, verb: LiveAction, ctx: ExtensionContext) => {
		// Claim by id, exactly like the phone endpoint; a stale selection never replies twice.
		// Close drops the ask (undoable), never parks it (brook 11-09: "do it or delete it").
		const a = verb === "close" ? dropLive(id, deps.dir, Date.now(), true) : takeLive(id, deps.dir);
		liveWidget(ctx);
		if (!a) { ctx.ui.notify("That ask was already handled.", "info"); return; }
		if (verb !== "close") pi.sendUserMessage(livePrompt(a, verb), ctx.isIdle() ? undefined : { deliverAs: "followUp" });
	};
	const liveFocus = createLiveFocus({
		rows: visibleRows,
		remove: ids => {
			commitRemove();
			pending = { ids, timer: setTimeout(commitRemove, UNDO_MS) }; setPendingDrop(ids, deps.dir);
			(pending.timer as { unref?: () => void }).unref?.();
		},
		render: () => { if (liveContext) liveWidget(liveContext); },
		act: (id, verb) => { if (liveContext) actRow(id, verb, liveContext); },
		actMany: ids => { if (liveContext) actMany(ids, liveContext); },
		gone: () => liveContext?.ui.notify("That ask was already handled.", "info"),
	});
	// A card row: Enter or s opens its picker, l puts it off (through the hub, like the phone).
	// Enter with marks: every marked row into the input, one "↳" line each, for one instruction (brook 11-03).
	// brook 11-09: "items just be same. I enter, it comes into the input box, that is enough, so we can discuss and decide one by one."
	// One item kind: Enter (one row or marked rows) puts the plain text into the input, nothing else; × (close) drops it.
	// brook 11-13: it sits there as a chip (like the image chip), with a space after it for his own words.
	const rowText = (id: string) => { const r = forYouRows(deps.dir).find(x => x.id === id); return r && chipLabel(r); };
	const actMany = (ids: string[], ctx: ExtensionContext) => {
		const text = ids.map(rowText).filter(Boolean).join("\n");
		if (!text) { ctx.ui.notify("Those were already handled.", "info"); return; }
		putInInput(ctx, `${text}\n`);
	};
	const actRow = (id: string, verb: LiveAction, ctx: ExtensionContext) => {
		if (verb === "close") {
			if (readLive(deps.dir).some(a => a.id === id)) return actLive(id, verb, ctx);
			removeRow(id); liveWidget(ctx);
			return;
		}
		const text = rowText(id);
		if (!text) { ctx.ui.notify("That ask was already handled.", "info"); return; }
		putInInput(ctx, `${text} `);
	};
	let asksShown = "";
	const check = async (ctx: any) => {
		if (!isCoordinator(ctx) || !ctx.hasUI) return;
		liveWidget(ctx);
		// brook 11-17: other sessions' open questions show here as pointers (from the hub), never as copies.
		const asks = askPointers(await sessions().catch(() => []) as never), k = asks.join("\n");
		if (k !== asksShown) { asksShown = k; ctx.ui.setWidget?.("foryou-asks", asks.length ? asks : undefined); }
		const any = forYouRows(deps.dir).length > 0;
		if (any !== badged) { badged = any; (deps.badge ?? ottyBadge)(any); }
	};
	const focusForYou = async (ctx: ExtensionContext) => {
		if (!isCoordinator(ctx) || ctx.mode !== "tui") return;
		liveContext = ctx;
		liveFocus.focus();
	};
	pi.registerShortcut(CARD_KEY, { description: "Into the 4u list", handler: async ctx => {
		// ⌘⇧Y: into the 4u list (same as ↓ on an empty input, brook 11-10).
		if (removeLiveInput && forYouRows(deps.dir).length && !liveFocus.selectedId) await focusForYou(ctx);
	} });
	const installLiveInput = (ctx: ExtensionContext) => {
		removeLiveInput?.(); removeLiveInput = undefined;
		liveContext = undefined; liveFocus.reset(); liveShown = "";
		if (!isCoordinator(ctx) || ctx.mode !== "tui" || !ctx.ui.onTerminalInput) return;
		removeLiveInput = ctx.ui.onTerminalInput(data => {
			if (matchesKey(data, CARD_KEY)) return undefined;
			if (pending && matchesKey(data, "u") && (liveFocus.selectedId || !ctx.ui.getEditorText())) {
				if (!isKeyRelease(data)) { const id = pending.ids[0]; clearTimeout(pending.timer); pending = undefined; setPendingDrop([], deps.dir); if (liveFocus.selectedId) liveFocus.select(id); liveWidget(ctx); }
				return { consume: true };
			}
			if (!liveFocus.selectedId && matchesKey(data, FOLD_KEY)) {
				if (!isKeyRelease(data)) { toggleFolded(deps.dir); liveWidget(ctx); }
				return { consume: true };
			}
			// A picker, dialog or overlay owns the keys while open: arrows navigate it, never 4u (brook 11-01).
			if (!editorHasKeyboard() && !liveFocus.selectedId) return undefined;
			// brook 11-10: "4u items use down arrow, because that's more frequent": ↓ on an empty input focuses the strip's first item.
			if (!liveFocus.selectedId && matchesKey(data, "down") && !ctx.ui.getEditorText() && forYouRows(deps.dir).length) {
				if (!isKeyRelease(data)) { liveContext = ctx; liveFocus.focus(); }
				return { consume: true };
			}
			return liveFocus.handleInput(data);
		});
	};
	// Pix's own loop prompts (card answers, handoffs) fold to one line on screen; the model still gets all of it.
	// Older loop prompts were stored as plain user messages: fold them the same way when drawn.
	pi.registerMarkdownTransformer?.((md, c) => {
		if (c.messageType === "assistant" && isForYouProcess && /^\s*No change\.?\s*$/i.test(md)) return "";
		if (c.messageType !== "user") return md;
		const q = quietSummary(md);
		if (q) return `↳ ${q}`;
		const f = loopPromptSummary(md);
		return f ? `↳ loop **${f.title}**${f.you ? `, you: ${f.you}` : ""}` : md;
	});
	pi.registerMessageRenderer(LOOP_MESSAGE, (message, { expanded, outputPad }, theme) => {
		const s = (message.details ?? {}) as { title?: string; you?: string };
		const head = `${theme.fg("accent", "↳ loop")} ${theme.bold(s.title ?? "")}${s.you ? theme.fg("dim", `, you: ${s.you}`) : ""}`;
		const box = new Box(outputPad, 0, (t: string) => theme.bg("customMessageBg", t));
		box.addChild(new Text(expanded ? `${head}\n${theme.fg("dim", String(message.content))}` : head, 0, 0));
		return box;
	});
	pi.on("input", async (event, ctx) => {
		// brook talking to 4u opens a "thread": the daemon holds new batches until it goes quiet.
		if (isCoordinator(ctx) && isBrookText(event.text)) markBrookActive(deps.dir); // Mac or phone (the hub)
		if (savedDraft && event.source === "interactive" && isCoordinator(ctx)) { const d = savedDraft; savedDraft = ""; setTimeout(quietly(() => { if (!ctx.ui.getEditorText?.()) ctx.ui.setEditorText(d); }), 0); }
		// A 4u chip (Mac input or phone input) reaches 4u as the item itself: id, source, who, gist.
		if (isCoordinator(ctx) && event.text.includes(CHIP_MARK)) { const text = chipExpand(event.text, forYouRows(deps.dir)); if (text !== event.text) return { action: "transform" as const, text }; }
		if (event.source !== "extension" || event.images?.length) return { action: "continue" as const };
		const m = loopMessage(event.text);
		if (!m) return { action: "continue" as const };
		pi.sendMessage(m, { triggerTurn: true, deliverAs: event.streamingBehavior ?? "followUp" });
		return { action: "handled" as const };
	});
	pi.on("session_start", (_e, ctx) => {
		isForYouProcess = isCoordinator(ctx);
		apply(ctx);
		installLiveInput(ctx);
		clearInterval(timer);
		timer = singleInterval("foryou-card", () => void check(ctx).catch(() => {}), deps.cardPollMs ?? CARD_POLL_MS);
		timer.unref?.();
	});
	pi.on("agent_end", (_e, ctx) => { void check(ctx).catch(() => {}); });
	// Job tracking: a session that owns a loop reports where it stands on every turn end, without being asked.
	pi.on("agent_end", (event: any, ctx) => {
		try {
			const id = ctx?.sessionManager?.getSessionId?.();
			if (!id || id === forYouSession.id) return;
			const last = [...(event?.messages ?? [])].reverse().find((m: any) => m?.role === "assistant");
			const text = typeof last?.content === "string" ? last.content : (last?.content ?? []).filter((p: any) => p?.type === "text").map((p: any) => p.text).join("\n");
			const name = ctx?.sessionManager?.getSessionName?.();
			trackTurn({ id, name, cwd: ctx?.cwd }, text, deps.dir);
			// Beside the session: a cheap model writes its one-line status (not awaited; no context or time taken from the turn).
			const user = [...(event?.messages ?? [])].reverse().find((m: any) => m?.role === "user");
			const ask = typeof user?.content === "string" ? user.content : (user?.content ?? []).filter((p: any) => p?.type === "text").map((p: any) => p.text).join("\n");
			const model = statusModel(deps.dir);
			if (model && !process.env.PIX_STATUS_OFF) void (deps.summarize ?? summarizeTurn)({ session: id, name, cwd: ctx?.cwd, ask, reply: text, model, dir: deps.dir });
		} catch { /* tracking never breaks a turn */ }
	});
	pi.on("session_start", (_e, ctx) => { badged = undefined; void check(ctx).catch(() => {}); });
	pi.on("session_shutdown", () => {
		clearInterval(timer); commitRemove();
		removeLiveInput?.(); removeLiveInput = undefined;
		liveContext = undefined; liveFocus.reset();
	});
	// /context html shows this block as "4u memory"; Pi's own /export cannot see it.
	setInjected("4u memory", async (ctx: any) => isCoordinator(ctx) ? coordinatorContext(deps.dir) : undefined);
	pi.on("before_agent_start", async (event, ctx) => {
		apply(ctx);
		if (!isCoordinator(ctx)) return undefined;
		try { return { systemPrompt: `${event.systemPrompt}\n\n${coordinatorContext(deps.dir)}` }; } catch { return undefined; }
	});
	// "@foryou:<id>" in any session: completion in the input box, and the full loop on send.
	pi.on("session_start", (_e, ctx) => { if (ctx.mode === "tui") ctx.ui.addAutocompleteProvider?.(current => withForYou(current, () => readOpen())); });
	pi.on("input", (event, ctx) => {
		// "@" makes this session the loop's home: later taps on the loop come back here.
		let text = event.text;
		try { text = expandForYou(text, ctx?.sessionManager?.getSessionId?.() ?? "pi", undefined, ctx?.cwd); } catch { /* list unreadable: keep text */ }
		return text !== event.text ? { action: "transform", text } : { action: "continue" };
	});
}
