import { hostBridge, hostServices, quietly } from "../shared/host-services.ts";
import { registerRenderer } from "../shared/message-renderer.ts";
import { interval, stopInterval } from "../shared/timers.ts";
import { setInjected } from "../shared/injected-context.ts";
import { editorHasKeyboard } from "../shared/editor-focus.ts";
/**
 * brook's flat 4u list in every session (brook 11-10, 12-05): the `foryou` tool (add, update, remove, list, remember), the
 * strip above the input and its keys. brook 12-14: there is no 4u session; meta sessions lead their areas and a prompt
 * from the list goes to one of them (route.ts). The daemon (daemon.ts) keeps reading mail and chats into the list.
 */
import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Box, Text, truncateToWidth } from "@earendil-works/pi-tui";
import { isKeyRelease, matchesKey } from "@earendil-works/pi-tui";
import { lineMemory, memoryTarget, previewMemoryEdit, saveMemoryEdit } from "./proactive-memory.ts";
import { rememberPerson } from "./people.ts";
import { askBrook, declinedText, noUiText, typedText } from "./memory-ask.ts";
import { ADD_REFUSED } from "./db.ts";
import { promptOrigin } from "./prompt-origin.ts";
import { addItem, listItems, removeItem, updateItem } from "./items.ts";
import { paths as proactivePaths } from "./proactive.ts";
import { readOpen } from "./proactive-store.ts";
import { expandForYou, withForYou } from "./foryou-mention.ts";
import { dropLive, readLive } from "./live-strip.ts";
import { bindStripHost, onStripChange, stripValue, stripWidth } from "../shared/strip-registry.ts";
import "./registrations.ts";
import { wordCut } from "../shared/strip-render.ts";
/** "when new" in /strip: rows that arrived within this long. */
const NEW_MS = 3_600_000;
import { forYouStrip, summaryLine, CHIP_MARK, chipExpand, chipLabel, STRIP_RULE, stripRule, stripPartLines, forYouDetail, forYouLines, forYouOrder, forYouRows } from "./for-you-list.ts";
import { paths } from "./proactive.ts";
export const FOLD_KEY = "ctrl+\\";
import { readFolded, toggleFolded } from "./for-you-list.ts";
import { createLiveFocus, type LiveAction } from "./live-focus.ts";

const TOOL = "foryou";

export interface ForYouDeps { dir?: string; cardPollMs?: number }
/** What the Phi app lends 4u (plugins/foryou/host.ts): the phone hub page, the strip text on the phone's screen, and the
 *  folding of Phi's own loop prompts. The list, the tool, the strip above the input and its keys are plain Pi and need none of it. */
export interface ForYouHost {
	registerHub(): void;
	setStripPart(id: string, part: [string, string] | null): void;
	loopMessage(text: string): { customType: string; content: string; display: boolean; details: unknown } | undefined;
	quietSummary(text: string): string | undefined;
	loopPromptSummary(text: string): { title: string; you?: string } | undefined;
}
/** Phi's own loop prompts go into Pi as this custom message type (core/loop-message.ts LOOP_MESSAGE). */
const LOOP_MESSAGE = "phi-loop";
/** Cmd+Shift+Y (Otty sends Cmd as super via the kitty keyboard protocol; plain Cmd+Y is Otty's Redo). */
export const CARD_KEY = "super+shift+y";
// The 4u card re-checks the inbox every 4 s: new items show quickly without a file watch per session.
const CARD_POLL_MS = 4000;
const memoryDirOf = (dir?: string) => proactivePaths(dir).dir;

export default function (pi: ExtensionAPI, deps: ForYouDeps = {}) {
	// The phone side (the bell page and its /api/foryou routes) is the Phi app's; the host may load after this plugin, so ask again at each session start.
	const bridge = hostBridge<ForYouHost>("foryou");
	const host = () => bridge.get();
	bridge.bind(pi); bindStripHost(pi);
	host().registerHub?.();
	const isPerson = (target: unknown, person?: string) => String(target ?? "").toLowerCase() === "person" || (!target && !!person);
	// brook 12-05 "it should be general": every TUI session draws the strip and handles its keys (showsStrip).
	const showsStrip = (ctx: any) => ctx?.mode === "tui" && !!ctx?.hasUI;

	// brook 11-10: one tool, flat items. add / update / remove / list. 11-11: remember asks brook now as a normal question (Save / Don't save / his own words: not written, sent back).
	const say = (text: string) => ({ content: [{ type: "text" as const, text }], details: {} });
	const listText = () => listItems(deps.dir).map(i => `- ${i.id}  ${i.text}  (${i.source})`).join("\n") || "(empty)";
	const rememberFact = async (p: { target?: unknown; person?: string; aliases?: string[]; add?: string[]; remove?: string[] }, ctx: any, id = "remember") => {
		// brook 12-01: people are written directly to the people table, no Save / Don't save.
		if (isPerson(p.target, p.person)) return say(rememberPerson(p, deps.dir));
		const t = memoryTarget(p as any), dir = memoryDirOf(deps.dir), add = p.add ?? [], rm = p.remove ?? [];
		if (!t || !(add.length + rm.length)) return say("Nothing saved (target brook|person with person=<name>, and lines to add or remove).");
		const by = sessionName(ctx) || "4u";
		const c = previewMemoryEdit(dir, t, add, rm, by);
		if (!c) return say("Nothing to save: already there, or the lines to remove were not found.");
		const label = "brook";
		const lines = [...c.removed.map(l => `- ${l}`), ...c.added.map(l => `+ ${l}`)].join("\n");
		const a = await askBrook(ctx, { id, question: `${by} wants to remember this in ${label} memory. Save it?`, context: lines, events: pi.events });
		if (a.kind === "noui") return say(noUiText);
		if (a.kind === "typed") return say(typedText(id, a.text));
		if (a.kind === "no") return say(declinedText);
		saveMemoryEdit(dir, t, add, rm, by);
		return say(`Saved to ${label} memory:\n${lines}`);
	};
	// Record the session carrying out the user's request. Its name is also the default source.
	const sessionName = (ctx: any) => ctx?.sessionManager?.getSessionName?.() || pi.getSessionName?.() || "";
	const origin = promptOrigin(pi);
	const add = (p: { text?: string; source?: string; refs?: string[]; sourceKey?: string }, ctx?: any) => {
		if (!origin.direct()) return say(ADD_REFUSED);
		const by = sessionName(ctx);
		const it = addItem({ text: p.text ?? "", source: p.source || by, refs: p.refs, sourceKey: p.sourceKey, by }, deps.dir, undefined, { kind: "direct-prompt" });
		return say(it ? `Added ${it.id}.` : "add needs text (and a source when the session has no name).");
	};
	const update = (id?: string, text?: string) => say(id && updateItem(id, text ?? "", deps.dir) ? `Updated ${id}.` : `No item ${id}, or empty text.`);
	const remove = (id?: string, why?: string) => say(id && removeItem(id, why ?? "", deps.dir) ? `Removed ${id}.` : `No item ${id}.`);
	const memoryParams = {
		target: Type.Optional(StringEnum(["brook", "person"] as const, { description: "remember: brook (facts about him and his preferences), person (with person=<name>)" })),
		person: Type.Optional(Type.String({ description: "remember, target=person: the person's name" })),
		aliases: Type.Optional(Type.Array(Type.String(), { description: "remember, target=person: other names, Feishu/WeChat ids" })),
		add: Type.Optional(Type.Array(Type.String(), { description: "remember: short lasting facts to add" })),
		remove: Type.Optional(Type.Array(Type.String(), { description: "remember: exact lines no longer true" })),
	};
	pi.registerTool({
		name: TOOL,
		label: "4u",
		description: "brook's 4u list, shared by every session: one flat list of items (text + source). list: read it. add only when brook directly asked you in this run: text, source (default: this session's name), refs. update: id, text. remove: id, why. remember: brook/4u targets ask brook now (Save / Don't save) to add or remove memory lines; target=person writes the people table directly, no question (add = facts appended to the background, remove = text dropped from it, aliases = other names or ids).",
		parameters: Type.Object({
			action: StringEnum(["list", "add", "update", "remove", "remember"] as const),
			id: Type.Optional(Type.String({ description: "update, remove: item id" })),
			text: Type.Optional(Type.String({ description: "add, update: one short line, who + what" })),
			source: Type.Optional(Type.String({ description: "add: where it came from (chat or mail name); default this session" })),
			sourceKey: Type.Optional(Type.String({ description: "add: the source key, as in the item brook picked" })),
			refs: Type.Optional(Type.Array(Type.String(), { description: "add: message ids" })),
			why: Type.Optional(Type.String({ description: "remove: why (handled by brook, by a session, not his)" })),
			...memoryParams,
		}),
		async execute(_id, p, _signal, _update, ctx) {
			if (p.action === "list") return say(listText());
			if (p.action === "remember") return rememberFact(p, ctx, _id);
			if (p.action === "add") return add(p, ctx);
			if (p.action === "update") return update(p.id, p.text);
			return remove(p.id, p.why);
		},
	});
	const apply = (ctx: any) => {
		const active = new Set(pi.getActiveTools());
		// foryou is in every session (brook 11-27).
		active.add(TOOL);
		active.delete("memory");
		pi.setActiveTools([...active]);
	};
	// The strip is the only 4u UI (brook 11-10): a flat list above the input; Enter puts a row's text in the input, × removes it.
	let savedDraft = "";
	// The pick takes the input for now; an unsent draft comes back once he sends it.
	const putInInput = (ctx: any, text: string) => { const d = ctx.ui.getEditorText?.() ?? ""; savedDraft = d && !d.startsWith(CHIP_MARK) ? d : savedDraft; ctx.ui.setEditorText(text); };
	const removeRow = (id: string) => { if (!dropLive(id, deps.dir)) removeItem(id, "brook ×", deps.dir); };
	// Focus stays in the existing strip; nothing changes size.
	let liveShown = "", liveContext: ExtensionContext | undefined, removeLiveInput: (() => void) | undefined;
	// brook 11-20: d / Backspace (after y) drops at once; no undo window. Dropped, never erased: the item is closed
	// and the phone's restore reopens it.
	const visibleRows = () => forYouOrder(forYouRows(deps.dir));
	const setWidget = (ui: ExtensionContext["ui"], body?: string[]) => {
		const content = body ? () => ({ render: (w: number) => [stripRule(w), ...body.map(l => truncateToWidth(l, w))], invalidate() {} }) : undefined;
		const ordered = hostServices(pi).setOrderedWidget;
		if (ordered) ordered(ui, "foryou-live", content);
		else ui.setWidget("foryou-live", content);
	};
	const liveWidget = (ctx: any) => {
		const rows = visibleRows(), selected = liveFocus.selectedId;
		const part = forYouStrip(deps.dir);
		const services = hostServices(pi);
		services.setScreenPart?.("foryou", part);
		const detail = liveFocus.detailId ? forYouDetail(liveFocus.detailId, deps.dir) : undefined;
		// At rest the Mac draws the same foryou part the phone gets; choosing (a selection) opens the Mac-only popup.
		// brook 2026-11-22 (/strip): 4u off hides the strip at rest; "when new" shows only rows from the last hour;
		// the max width cuts each row at a word. Choosing (a selection) and detail always show.
		const mode = stripValue("foryou"), fresh = new Set(rows.filter(r => Date.now() - r.at < NEW_MS).map(r => r.id));
		const restPart = mode === "off" ? undefined : mode === "when new" && part ? { ...part, rows: part.rows.filter(r => fresh.has(r.id)) } : part;
		const atRest = () => stripPartLines(restPart)?.map(l => wordCut(l, stripWidth("foryou")));
		const body = detail ?? (rows.some(x => x.id === selected) ? forYouLines(rows, selected, false, false, Date.now(), liveFocus.marked, liveFocus.confirming?.length) : atRest()), lines = body && [STRIP_RULE, ...body], key = JSON.stringify(lines ?? null);
		if (key === liveShown || (!liveShown && !lines)) return;
		liveShown = key;
		// A component, so the rule spans the full pane width like the input box line (brook 11-05).
		setWidget(ctx.ui, body);
	};
	// Close drops an ask (undoable), never parks it (brook 11-09: "do it or delete it"); a stale selection drops nothing twice.
	const closeAsk = (id: string, ctx: ExtensionContext) => {
		const a = dropLive(id, deps.dir, Date.now(), true);
		liveWidget(ctx);
		if (!a) ctx.ui.notify("That ask was already handled.", "info");
	};
	const liveFocus = createLiveFocus({
		rows: visibleRows,
		remove: ids => { for (const id of ids) removeRow(id); if (liveContext) liveWidget(liveContext); },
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
			if (readLive(deps.dir).some(a => a.id === id)) return closeAsk(id, ctx);
			removeRow(id); liveWidget(ctx);
			return;
		}
		const text = rowText(id);
		if (!text) { ctx.ui.notify("That ask was already handled.", "info"); return; }
		putInInput(ctx, `${text} `);
	};
	const check = async (ctx: any) => {
		try { { const n = readOpen(deps.dir).filter(i => i.status === "pending").length; host().setStripPart?.("foryou", n ? ["foryou", summaryLine(n, readOpen(deps.dir).filter(i => i.status === "pending" && (i as { urgency?: number }).urgency).length)] : null); } } catch { /* the strip count is best effort */ }
		if (showsStrip(ctx)) liveWidget(ctx);
	};
	const focusForYou = async (ctx: ExtensionContext) => {
		if (!showsStrip(ctx)) return;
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
		if (!showsStrip(ctx) || !ctx.ui.onTerminalInput) return;
		removeLiveInput = ctx.ui.onTerminalInput(data => {
			if (matchesKey(data, CARD_KEY)) return undefined;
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
	// Phi's own loop prompts (card answers, handoffs) fold to one line on screen; the model still gets all of it.
	// Older loop prompts were stored as plain user messages: fold them the same way when drawn.
	pi.registerMarkdownTransformer?.((md, c) => {
		if (c.messageType !== "user") return md;
		const q = host().quietSummary?.(md);
		if (q) return `↳ ${q}`;
		const f = host().loopPromptSummary?.(md);
		return f ? `↳ loop **${f.title}**${f.you ? `, you: ${f.you}` : ""}` : md;
	});
	registerRenderer(pi, LOOP_MESSAGE, (message: any, { expanded, outputPad }: any, theme: any) => {
		const s = (message.details ?? {}) as { title?: string; you?: string };
		const head = `${theme.fg("accent", "↳ loop")} ${theme.bold(s.title ?? "")}${s.you ? theme.fg("dim", `, you: ${s.you}`) : ""}`;
		const box = new Box(outputPad, 0, (t: string) => theme.bg("customMessageBg", t));
		box.addChild(new Text(expanded ? `${head}\n${theme.fg("dim", String(message.content))}` : head, 0, 0));
		return box;
	});
	pi.on("input", async (event, ctx) => {
		if (savedDraft && event.source === "interactive") { const d = savedDraft; savedDraft = ""; setTimeout(quietly(() => { if (!ctx.ui.getEditorText?.()) ctx.ui.setEditorText(d); }), 0); }
		// A 4u chip (Mac input or phone input) reaches 4u as the item itself: id, source, who, gist.
		if (event.text.includes(CHIP_MARK)) { const text = chipExpand(event.text, forYouRows(deps.dir)); if (text !== event.text) return { action: "transform" as const, text }; }
		if (event.source !== "extension" || event.images?.length) return { action: "continue" as const };
		const m = host().loopMessage?.(event.text);
		if (!m) return { action: "continue" as const };
		pi.sendMessage(m, { triggerTurn: true, deliverAs: event.streamingBehavior ?? "followUp" });
		return { action: "handled" as const };
	});
	pi.on("session_start", (_e, ctx) => {
		bridge.bind(pi); bindStripHost(pi); host().registerHub?.();
		onStripChange("foryou", () => { liveShown = ""; liveWidget(ctx); });
		apply(ctx);
		installLiveInput(ctx);
		interval("foryou-card", () => check(ctx), deps.cardPollMs ?? CARD_POLL_MS, pi);
	});
	pi.on("agent_end", (_e, ctx) => { void check(ctx).catch(() => {}); });
	pi.on("session_start", (_e, ctx) => { void check(ctx).catch(() => {}); });
	pi.on("session_shutdown", () => {
		stopInterval("foryou-card");
		removeLiveInput?.(); removeLiveInput = undefined;
		liveContext = undefined; liveFocus.reset();
	});
	pi.on("before_agent_start", (_event, ctx) => { apply(ctx); });
	// "@foryou:<id>" in any session: completion in the input box, and the full loop on send.
	pi.on("session_start", (_e, ctx) => { if (ctx.mode === "tui") ctx.ui.addAutocompleteProvider?.(current => withForYou(current, () => readOpen())); });
	pi.on("input", (event, ctx) => {
		// "@" makes this session the loop's home: later taps on the loop come back here.
		let text = event.text;
		try { text = expandForYou(text, ctx?.sessionManager?.getSessionId?.() ?? "pi", undefined, ctx?.cwd); } catch { /* list unreadable: keep text */ }
		origin.input(event, text, ctx?.isIdle?.() ?? false);
		return text !== event.text ? { action: "transform", text } : { action: "continue" };
	});
}
