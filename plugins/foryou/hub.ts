import { hideLine, isAutonomy, readLines, setLineAutonomy } from "./proactive-lines.ts";
// 4u's side of the phone hub: its list event, card fields on the 4u session, and /api/foryou routes.
import { doAllPrompt, dropLive, livePrompt, readLive, restoreLive, takeLive } from "./live-strip.ts";
import { bringBack, filteredView, isRule, setRule } from "./filtered.ts";
import { watchFile, unwatchFile } from "node:fs";
import { forYouRows, forYouStrip, setFolded, stripCards } from "./for-you-list.ts";
import type { HubPlugin } from "../core/hub-plugin.ts";
import { avatarFile, readFileOrUndefined, sourceIconFile } from "../core/avatarkit.ts";
import { paths as proactivePaths } from "./proactive.ts";
import { editMemoryLine, markMemorySeen, memoryUnseen, memoryView, removeMemoryLine } from "./proactive-memory.ts";
import { approveProposal, listProposals, rejectProposal } from "./memory-proposals.ts";
import { restoreItem, setItemAutonomy, contextSections, coordinatorContext, actItem, answerCard, startForYou, currentCard, waitingCards, forYouSession, sessionLine, dismissItem, doneItem, forYouView, nowItem, type Card, type CardAnswer } from "./proactive-store.ts";

export interface ForYouHubOptions {
	/** Proactive list folder; defaults to ~/.pix/proactive. Tests inject a temp dir and launcher. */
	dir?: string;
	start?: (prompt: string) => Promise<unknown>;
	act?: (id: string, focus?: boolean, into?: string, cwd?: string) => Promise<unknown>;
}

export function avatarRoute(path: string): { status: number; body: unknown } {
	const enc = path.slice("/api/foryou/avatar/".length); let q: URLSearchParams; try { q = new URLSearchParams(Buffer.from(enc, "base64url").toString("utf8")); } catch { q = new URLSearchParams(); }
	const badge = q.get("badge");
	const f = badge ? sourceIconFile(badge) : q.get("name") ? avatarFile({ name: q.get("name")!.slice(0, 80), source: (q.get("source") || undefined) as any, id: q.get("id")?.slice(0, 80) || undefined }) : undefined;
	const b = readFileOrUndefined(f);
	return b && b.length < 900_000 ? { status: 200, body: { mimeType: f!.endsWith(".png") ? "image/png" : "image/jpeg", data: b.toString("base64") } } : { status: 404, body: { error: "no picture" } };
}

/** Phone requests the relay may forward for 4u. */
/** One message for a multi-select answer: every loop id up top, his instruction once, then each loop's own context. */
export const batchPrompt = (ids: string[], own: string, parts: string[]) =>
	`[4u: brook selected ${ids.length} and answered them together] ${ids.join(", ")}.\n` +
	(own ? `brook's instruction (once, for all of them): ${own}\n` : "brook tapped Do on all of them.\n") +
	`Handle them as one batch: one plan, one short report. Close each loop with its own id.\n\n` +
	parts.map((p, i) => `--- ${i + 1}/${parts.length} ${ids[i]}\n${p}`).join("\n\n");

export const forYouRelayAllowed = (path: string, method: string) =>
	method === "POST" && (path === "/api/foryou/live/all/do" || path === "/api/foryou/fold" || path === "/api/foryou/batch" || /^\/api\/foryou\/live\/[A-Za-z0-9_-]{1,40}\/(reply|show|close|drop|restore)$/.test(path) || /^\/api\/foryou\/[A-Za-z0-9_-]{1,40}\/(dismiss|restore)$/.test(path)) ||
	method === "GET" && path === "/api/foryou/filtered" || method === "POST" && (path === "/api/foryou/filtered/rule" || /^\/api\/foryou\/filtered\/[A-Za-z0-9_-]{1,300}\/back$/.test(path)) ||
	method === "GET" && (path === "/api/foryou" || path === "/api/foryou/memory" || /^\/api\/foryou\/avatar\/[A-Za-z0-9_-]{1,400}$/.test(path)) || method === "POST" && (path === "/api/foryou/memory/seen" || path === "/api/foryou/memory/remove" || path === "/api/foryou/memory/edit" || /^\/api\/foryou\/memory\/proposal\/[a-f0-9]{8}\/(save|reject)$/.test(path)) || method === "POST" && path === "/api/foryou/chat" || method === "POST" && /^\/api\/foryou\/[A-Za-z0-9_-]{1,40}\/(act|dismiss|later|done|now|card)$/.test(path) || method === "POST" && /^\/api\/foryou\/line\/[A-Za-z0-9_-]{1,60}\/(hide|autonomy)$/.test(path) || method === "GET" && path === "/api/foryou/context" || method === "POST" && /^\/api\/foryou\/[A-Za-z0-9_-]{1,40}\/autonomy$/.test(path);

export const forYouHub = (options: ForYouHubOptions = {}): HubPlugin => hub => {
	const dir = options.dir;
	const live = () => hub.liveSessions();
	// The page shows each loop with its real buttons and where each one goes (same as the card).
	const pdir = proactivePaths(dir).dir;
	const forYou = () => ({ ...forYouView(dir), live: readLive(dir), cards: waitingCards(dir, live(), Date.now(), 50), order: forYouRows(dir).map(r => r.id), strip: stripCards(dir), macStrip: forYouStrip(dir), memoryNew: memoryUnseen(pdir), memoryProposals: listProposals(pdir).length });
	// The card: the oldest loop that needs brook, shown in the 4u session (one at a time).
	let card: Card | undefined = currentCard(dir, live());
	let cards: Card[] = waitingCards(dir, live());
	let knownItems = new Set(forYou().pending.map(i => i.id));
	const onProactive = () => {
		const view = forYou(), list = view.pending;
		hub.publish("foryou", view);
		for (const it of list) if (!knownItems.has(it.id) && !it.quiet) hub.notify({ title: "4u", body: it.title, session: forYouSession.id, tag: `foryou-${it.id}`, foryou: true });
		knownItems = new Set(list.map(i => i.id));
		const before = JSON.stringify(cards); card = currentCard(dir, live()); cards = waitingCards(dir, live());
		if (before !== JSON.stringify(cards)) hub.refreshSession(forYouSession.id);
	};
	const inbox = proactivePaths(dir).inbox, health = proactivePaths(dir).health, memLog = proactivePaths(dir).memoryLog;
	// One 4u hub per process: drop watchers leaked by earlier instances (a hub start that lost the port race, before ac9bca3).
	for (const f of [inbox, health, memLog, `${pdir}/live.json`]) unwatchFile(f);
	watchFile(inbox, { interval: 2000 }, onProactive);
	watchFile(health, { interval: 5000 }, onProactive);
	watchFile(memLog, { interval: 3000 }, onProactive);
	const liveFile = `${pdir}/live.json`, foldMark = `${pdir}/list-folded`;
	unwatchFile(foldMark); watchFile(foldMark, { interval: 2000 }, onProactive);
	watchFile(liveFile, { interval: 2000 }, onProactive);
	// Parked loops come back by time, not by a file change: re-check every minute.
	// One wake timer per process: a reload or a lost port race must not leave the old one re-reading the inbox every minute.
	const g = globalThis as any;
	if (g.__pixForYouWake) clearInterval(g.__pixForYouWake);
	const wake = g.__pixForYouWake = setInterval(() => { if (forYou().pending.some(i => !knownItems.has(i.id))) onProactive(); }, 60_000);
	wake.unref();
	const failed = (error: unknown) => ({ status: 500, body: { error: `Could not start Pi: ${error instanceof Error ? error.message : String(error)}` } });

	return {
		initial: () => [["foryou", forYou()]],
		// A session that owns a line is shown by the line's name ("Kestrel launch"), not its folder ("mango").
		summary: id => {
			const line = id === forYouSession.id ? undefined : sessionLine(id, dir);
			return { ...(id === forYouSession.id && card ? { card: true } : {}), ...(line ? { line: line.name } : {}) };
		},
		session: (id, snap) => {
			if (id !== forYouSession.id) return undefined;
			// One screen state (11-10): the 4u strip is the Mac-built foryou part. A 4u snapshot that came without it (no TUI,
			// an older plugin) gets it here, still on the Mac, so the page never builds its own strip.
			const screen: any[] = Array.isArray(snap?.screen) ? snap.screen : [];
			const strip = screen.some(r => r?.kind === "foryou") ? undefined : forYouStrip(dir);
			const extra = strip && strip.count ? { screen: [...screen, { kind: "foryou", foryou: strip }] } : {};
			return card ? { ...extra, card, cards } : Object.keys(extra).length ? extra : undefined;
		},
		// A session joining can add a "Send to" button to the card.
		sessionJoined: id => { if (id !== forYouSession.id) onProactive(); },
		close: () => { unwatchFile(inbox, onProactive); unwatchFile(health, onProactive); unwatchFile(memLog, onProactive); unwatchFile(liveFile, onProactive); unwatchFile(foldMark, onProactive); clearInterval(wake); if (g.__pixForYouWake === wake) g.__pixForYouWake = undefined; },
		async route(method, path, body) {
			if (method === "GET" && path === "/api/foryou") return { status: 200, body: forYou() };
			// Live strip: asks that came in mid-thread. reply/show tell 4u; close drops it (undoable).
			// Do all: one 4u turn for every waiting ask; rows clear as each is handled (loop made/closed, his reply).
			if (method === "POST" && path === "/api/foryou/live/all/do") {
				const list = readLive(dir);
				if (!list.length) return { status: 200, body: { ok: true, count: 0 } };
				const text = doAllPrompt(list);
				if (!hub.queue(forYouSession.id, text)) await (options.start ?? startForYou)(text).catch(() => {});
				return { status: 200, body: { ok: true, count: list.length } };
			}
			// Drop on brook's word (long-press select on the phone): logged in live-dropped.jsonl, restore brings it back.
			const dropMatch = method === "POST" && path.match(/^\/api\/foryou\/live\/([A-Za-z0-9_-]{1,40})\/(drop|restore)$/);
			if (dropMatch) {
				const a = dropMatch[2] === "drop" ? dropLive(dropMatch[1], dir, Date.now(), true) : restoreLive(dropMatch[1], dir);
				hub.publish("foryou", forYou());
				return a ? { status: 200, body: { ok: true } } : { status: 404, body: { error: "no such ask" } };
			}
			const restoreMatch = method === "POST" && path.match(/^\/api\/foryou\/([A-Za-z0-9_-]{1,40})\/restore$/);
			if (restoreMatch) { const ok = restoreItem(restoreMatch[1], dir); onProactive(); return ok ? { status: 200, body: { ok } } : { status: 404, body: { error: "not dropped" } }; }
			const liveMatch = method === "POST" && path.match(/^\/api\/foryou\/live\/([A-Za-z0-9_-]{1,40})\/(reply|show|close)$/);
			if (liveMatch) {
				// Close drops the ask (undoable); everything else acts (brook 11-09: "do it or delete it").
				const a = liveMatch[2] === "close" ? dropLive(liveMatch[1], dir, Date.now(), true) : takeLive(liveMatch[1], dir);
				if (!a) return { status: 404, body: { error: "no such ask" } };
				// His own words from the input (a pick he edited before sending) ride along as the instruction.
				const own = liveMatch[2] === "reply" ? String((await body().catch(() => ({})) as any)?.text ?? "").replace(/\s+/g, " ").trim().slice(0, 2000) : "";
				if (liveMatch[2] !== "close") { const text = livePrompt(a, liveMatch[2] as "reply" | "show") + (own ? `\nbrook's instruction: ${own}` : ""); if (!hub.queue(forYouSession.id, text)) await (options.start ?? startForYou)(text).catch(() => {}); }
				hub.publish("foryou", forYou());
				return { status: 200, body: { ok: true } };
			}
			// Filtered: every judged batch, bring one back to 4u, per-chat always show / always mute.
			if (method === "GET" && path === "/api/foryou/filtered") return { status: 200, body: filteredView(dir) };
			const backMatch = method === "POST" && path.match(/^\/api\/foryou\/filtered\/([A-Za-z0-9_-]{1,300})\/back$/);
			if (backMatch) {
				const r = bringBack(backMatch[1], dir);
				if (!r) return { status: 404, body: { error: "no such batch" } };
				const sent = hub.queue(forYouSession.id, r.prompt) || await (options.start ?? startForYou)(r.prompt).then(() => true, () => false);
				return sent ? { status: 200, body: { ok: true } } : { status: 503, body: { error: "4u is not running" } };
			}
			// The fold is shared with the Mac (ctrl+\\): fold on one, folded on both (brook 11-09).
			if (method === "POST" && path === "/api/foryou/fold") {
				const input = await body();
				setFolded(!!input?.folded, dir); onProactive();
				return { status: 200, body: { folded: !!input?.folded } };
			}
			if (method === "POST" && path === "/api/foryou/filtered/rule") {
				const input = await body();
				if (typeof input?.sourceKey !== "string" || !/^[a-z-]+:[^\s]{1,200}$/.test(input.sourceKey) || !isRule(input.rule)) return { status: 400, body: { error: "sourceKey and rule (show, mute, none) needed" } };
				return { status: 200, body: { rules: setRule(input.sourceKey, input.rule, dir) } };
			}
			// A post's person photo or app badge, as JSON so it passes the relay. 404 = initials / no badge.
			if (method === "GET" && /^\/api\/foryou\/avatar\/[A-Za-z0-9_-]{1,400}$/.test(path)) return avatarRoute(path);
			// Memory: what 4u learned, readable and removable by brook. Only the memory folder.
			if (method === "GET" && path === "/api/foryou/memory") return { status: 200, body: memoryView(pdir) };
			if (method === "POST" && path === "/api/foryou/memory/edit") {
				const input = await body().catch(() => ({})) as any;
				const ok = typeof input?.card === "string" && typeof input?.line === "string" && typeof input?.text === "string" && editMemoryLine(pdir, input.card, input.line.slice(0, 2000), input.text.slice(0, 2000));
				onProactive();
				return ok ? { status: 200, body: { ok: true } } : { status: 404, body: { error: "line not found" } };
			}
			// What 4u sees now: each section of its injected prompt and its size.
			if (method === "GET" && path === "/api/foryou/context") return { status: 200, body: { sections: contextSections(coordinatorContext(dir)) } };
			// brook's Save / Don't save on a memory proposal. Only the paired page calls this (hub token); no agent tool does.
			const pm = method === "POST" && path.match(/^\/api\/foryou\/memory\/proposal\/([a-f0-9]{8})\/(save|reject)$/);
			if (pm) {
				const r = pm[2] === "save" ? approveProposal(pdir, pm[1]) : { ok: rejectProposal(pdir, pm[1]) };
				onProactive();
				return r.ok ? { status: 200, body: { ok: true, ...(r.note ? { note: r.note } : {}) } } : { status: r.note ? 409 : 404, body: { error: r.note ?? "no such proposal" } };
			}
			if (method === "POST" && path === "/api/foryou/memory/seen") { markMemorySeen(pdir); onProactive(); return { status: 200, body: { ok: true } }; }
			if (method === "POST" && path === "/api/foryou/memory/remove") {
				const input = await body().catch(() => ({})) as any;
				const ok = typeof input?.card === "string" && typeof input?.line === "string" && removeMemoryLine(pdir, input.card, input.line.slice(0, 2000));
				onProactive();
				return ok ? { status: 200, body: { ok: true } } : { status: 404, body: { error: "line not found" } };
			}
			// The bell page's chat box: talk to 4u (queued if it is open, else it starts with this message).
			if (method === "POST" && path === "/api/foryou/chat") {
				const text = String((await body().catch(() => ({})) as any)?.text ?? "").trim().slice(0, 8000);
				if (!text) return { status: 400, body: { error: "empty" } };
				try { if (!hub.queue(forYouSession.id, text)) await (options.start ?? startForYou)(text); } catch (error) { return failed(error); }
				return { status: 200, body: { ok: true } };
			}
			// Multi-select (brook 11-03): one answer for several cards and asks = ONE message to 4u, listing every loop id
			// and his instruction once. Cards handed to a live owner still go to that owner (a different session).
			if (method === "POST" && path === "/api/foryou/batch") {
				const input = await body().catch(() => ({})) as any;
				const own = String(input?.text ?? "").replace(/\s+/g, " ").trim().slice(0, 2000);
				const items = (Array.isArray(input?.items) ? input.items : []).filter((x: any) => x && /^[A-Za-z0-9_-]{1,40}$/.test(String(x.id)) && (x.kind === "card" || x.kind === "live")).slice(0, 50);
				if (!items.length) return { status: 400, body: { error: "nothing selected" } };
				const parts: string[] = [], ids: string[] = [], gone: string[] = [];
				try {
					for (const x of items) {
						if (x.kind === "live") { const a = takeLive(x.id, dir); if (!a) { gone.push(x.id); continue; } ids.push(`live ask ${a.sourceKey}`); parts.push(livePrompt(a, "reply")); continue; }
						// Each card is answered as Do (his own words stay in the batch message once, not repeated per card).
						const r = answerCard(x.id, "do", { live: live(), by: input?.by === "mac" ? "mac" : "phone", dir });
						if (!r) { gone.push(x.id); continue; }
						if (r.note) hub.note?.(forYouSession.id, r.note);
						if (r.into) await (options.act ?? ((y: string, _f?: boolean, i?: string) => actItem(y, { dir, send: hub.queue, live: live(), into: i })))(r.item.id, false, r.into, undefined);
						if (r.here) { ids.push(`loop ${x.id}`); parts.push(r.here); }
					}
					if (parts.length) {
						const text = batchPrompt(ids, own, parts);
						if (!hub.queue(forYouSession.id, text)) await (options.start ?? startForYou)(text);
					}
				} catch (error) { onProactive(); return failed(error); }
				onProactive(); hub.publish("foryou", forYou());
				return { status: 200, body: { ok: true, sent: ids.length, gone } };
			}
			// A card answer (phone or Mac): first answer wins. Do it / Discuss / Something else run in 4u;
			// a session button hands the loop to that session (live: queued there; "new": a session in its project).
			const cardMatch = path.match(/^\/api\/foryou\/([A-Za-z0-9_-]{1,40})\/card$/);
			if (method === "POST" && cardMatch) {
				const input = await body().catch(() => ({})) as any;
				const answer = String(input?.answer ?? "") as CardAnswer;
				const r = answerCard(cardMatch[1], answer, { choice: typeof input?.choice === "number" ? input.choice : undefined, to: typeof input?.to === "string" ? input.to : undefined, live: live(), text: typeof input?.text === "string" ? input.text : undefined, by: input?.by === "mac" ? "mac" : "phone", dir });
				if (!r) { onProactive(); return { status: 409, body: { error: "This card was already answered" } }; }
				try {
					if (r.note) hub.note?.(forYouSession.id, r.note);
					if (r.here && !hub.queue(forYouSession.id, r.here)) await (options.start ?? startForYou)(r.here);
					if (r.into) await (options.act ?? ((x: string, _f?: boolean, i?: string) => actItem(x, { dir, send: hub.queue, live: live(), into: i })))(r.item.id, false, r.into, undefined);
				} catch (error) { onProactive(); return failed(error); }
				onProactive();
				return { status: 200, body: { ok: true } };
			}
			// Swipe away a stale line of work: retire it (hidden), like the judge does.
			const lm = method === "POST" && path.match(/^\/api\/foryou\/line\/([A-Za-z0-9_-]{1,60})\/hide$/);
			const am = method === "POST" && path.match(/^\/api\/foryou\/line\/([A-Za-z0-9_-]{1,60})\/autonomy$/);
			if (am) { const want = (await body().catch(() => ({})) as any)?.level; const v = setLineAutonomy(am[1], isAutonomy(want) ? want : undefined, dir); onProactive(); return v ? { status: 200, body: { autonomy: v } } : { status: 404, body: { error: "no such line" } }; }
			// The card's chip: brook changes a loop's level; 4u hears it and re-routes.
			const im = method === "POST" && path.match(/^\/api\/foryou\/([A-Za-z0-9_-]{1,40})\/autonomy$/);
			if (im && im[1] !== "line") {
				const want = (await body().catch(() => ({})) as any)?.level;
				const r = setItemAutonomy(im[1], want, dir);
				if (!r) return { status: 404, body: { error: "no such loop" } };
				const msg = `[autonomy] brook set loop ${im[1]} to ${r.level}. Re-route it: do = start it now (or hand it to the owner) and report after; prepare = do the work, put the result on the card, wait for OK; discuss = stop any work on it and ask him first.`;
				try { if (!hub.queue(forYouSession.id, msg)) await (options.start ?? startForYou)(msg); } catch { /* 4u will see it on its next turn */ }
				onProactive();
				return { status: 200, body: { autonomy: r.level } };
			}
			if (lm) { const ok = hideLine(lm[1], dir); onProactive(); return ok ? { status: 200, body: { ok } } : { status: 404, body: { error: "no such line" } }; }
			const m = path.match(/^\/api\/foryou\/([A-Za-z0-9_-]{1,40})\/(act|dismiss|done|now)$/);
			if (method !== "POST" || !m) return undefined;
			const input = await body().catch(() => ({})) as any;
			const [, id, verb] = m;
			if (verb !== "act") {
				const ok = ({ dismiss: dismissItem, done: doneItem, now: nowItem } as const)[verb as "dismiss"](id, dir);
				onProactive();
				return ok ? { status: 200, body: { ok } } : { status: 404, body: { error: "already handled" } };
			}
			try {
				const focus = input?.focus === true;
				// Phone and Mac send nothing: the coordinator gets it. The coordinator's loops tool sends
				// `into` (a session id or "new") and maybe `cwd` to hand it on.
				const into = typeof input?.into === "string" && /^[\w.-]{1,80}$/.test(input.into) ? input.into : undefined;
				const cwd = typeof input?.cwd === "string" && (input.cwd.startsWith("/") || input.cwd.startsWith("~/")) ? input.cwd : undefined;
				const it = await (options.act ?? ((x, f, i, c) => actItem(x, { dir, send: hub.queue, focus: f, live: live(), into: i, cwd: c })))(id, focus, into, cwd);
				onProactive();
				return it ? { status: 202, body: { started: true, session: typeof (it as any).session === "string" ? (it as any).session : "" } } : { status: 404, body: { error: "already handled" } };
			} catch (error) { return failed(error); }
		},
	};
};
