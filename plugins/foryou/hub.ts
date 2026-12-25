// 4u's side of the phone hub: its list event and /api/foryou routes. brook 12-14: no 4u session; a prompt from the list
// goes to the meta session of the item's area, else the session brook has open, else the item stays (route.ts).
import { quietly } from "../shared/stale.ts";
import { doAllPrompt, dropLive, livePrompt, readLive, restoreLive, takeLive } from "./live-strip.ts";
import { bringBack, filteredView, isRule, setRule } from "./filtered.ts";
import { addFeedback, filterLog } from "./filter-log.ts";
import { watchFile, unwatchFile } from "node:fs";
import { forYouRows, forYouStrip } from "./for-you-list.ts";
import { removeItem, restoreItem } from "./items.ts";
import { dbPath } from "./db.ts";
import { intake, IntakeError } from "./intake.ts";
import type { HubPlugin, RelayRule } from "../shared/hub-plugin.ts";
import { avatarFile, readFileOrUndefined, sourceIconFile } from "./avatarkit.ts";
import { paths as proactivePaths } from "./proactive.ts";
import "./phi-registrations.ts"; // the hub process draws 4u inputs as 4u cards too
import "./state-log.ts";
import { watchingCount } from "./settings.ts";
import { listPeople } from "./people.ts";
import { editMemoryLine, markMemorySeen, memoryUnseen, memoryView, removeMemoryLine } from "./proactive-memory.ts";
import { forYouView } from "./proactive-store.ts";
import { areaNames, KEPT, routeTarget, type Target } from "./route.ts";

export interface ForYouHubOptions {
	/** Proactive list folder; defaults to ~/.phi/proactive. Tests inject a temp dir. */
	dir?: string;
	/** The board's parents (tests); defaults to phi.db kv session-parents. */
	parents?: () => Record<string, string>;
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
const batchPrompt = (ids: string[], own: string, parts: string[]) =>
	`[4u: brook selected ${ids.length} and answered them together] ${ids.join(", ")}.\n` +
	(own ? `brook's instruction (once, for all of them): ${own}\n` : "brook tapped Do on all of them.\n") +
	`Handle them as one batch: one plan, one short report. Close each loop with its own id.\n\n` +
	parts.map((p, i) => `--- ${i + 1}/${parts.length} ${ids[i]}\n${p}`).join("\n\n");

export const forYouRelayAllowed = (path: string, method: string) =>
	method === "POST" && (path === "/api/foryou/live/all/do" || path === "/api/foryou/batch" || /^\/api\/foryou\/live\/[A-Za-z0-9_-]{1,40}\/(reply|show|close|drop|restore)$/.test(path) || /^\/api\/foryou\/[A-Za-z0-9_-]{1,40}\/(dismiss|restore)$/.test(path)) ||
	method === "GET" && (path === "/api/foryou/filtered" || path === "/api/filter-log") || method === "POST" && path === "/api/filter-log/feedback" || method === "POST" && (path === "/api/foryou/filtered/rule" || /^\/api\/foryou\/filtered\/[A-Za-z0-9_-]{1,300}\/back$/.test(path)) ||
	method === "GET" && (path === "/api/foryou" || path === "/api/foryou/memory" || path === "/api/foryou/people" || /^\/api\/foryou\/avatar\/[A-Za-z0-9_-]{1,400}$/.test(path)) || method === "POST" && (path === "/api/foryou/memory/seen" || path === "/api/foryou/memory/remove" || path === "/api/foryou/memory/edit") || method === "POST" && /^\/api\/foryou\/[A-Za-z0-9_-]{1,40}\/(dismiss|done|card)$/.test(path) || method === "POST" && /^\/api\/foryou\/[A-Za-z0-9_-]{1,40}\/autonomy$/.test(path);

// Parked loops come back by time, not by a file change; a minute is the smallest park unit.
const WAKE_MS = 60_000;
/** The strip every screen shows (the Mac strip). */
export const shownStrip = (dir?: string) => forYouStrip(dir);

export const forYouHub = (options: ForYouHubOptions = {}): HubPlugin => hub => {
	const dir = options.dir;
	const live = () => hub.liveSessions();
	// The page shows each loop with its real buttons and where each one goes (same as the card).
	const pdir = proactivePaths(dir).dir;
	const forYou = () => ({ ...forYouView(dir, undefined, watchingCount()), live: readLive(dir), macStrip: shownStrip(dir) });
	let knownItems = new Set(forYou().pending.map(i => i.id));
	const onProactive = () => {
		const view = forYou(), list = view.pending;
		hub.publish("foryou", view);
		for (const it of list) if (!knownItems.has(it.id) && !it.quiet) hub.notify({ title: "4u", body: it.title, session: "", tag: `foryou-${it.id}`, view: "foryou" });
		knownItems = new Set(list.map(i => i.id));
	};
	// brook 11-20: the list is foryou.db; a write lands in its WAL file first, so watch both.
	// Health problems are a column of the round row, so the db watch covers them too.
	const inbox = `${dbPath(dir)}-wal`, liveFile = dbPath(dir), memLog = proactivePaths(dir).memoryLog;
	// One 4u hub per process: drop watchers leaked by earlier instances (a hub start that lost the port race, before ac9bca3).
	for (const f of [inbox, liveFile, memLog]) unwatchFile(f);
	watchFile(inbox, { interval: 2000 }, onProactive);
	watchFile(memLog, { interval: 3000 }, onProactive);
	watchFile(liveFile, { interval: 2000 }, onProactive);
	// Parked loops come back by time, not by a file change: re-check every minute.
	// One wake timer per process: a reload or a lost port race must not leave the old one re-reading the inbox every minute.
	const g = globalThis as any;
	if (g.__phiForYouWake) clearInterval(g.__phiForYouWake);
	const wake = g.__phiForYouWake = setInterval(quietly(() => { if (forYou().pending.some(i => !knownItems.has(i.id))) onProactive(); }), WAKE_MS);
	wake.unref();
	// Where a prompt goes (route.ts): the meta session over the items' area, else the session brook has open (`session`
	// in the request), else nowhere (503: nothing taken, the items stay on the list).
	const target = (itemIds: string[], open: unknown): Target | undefined => routeTarget({ names: itemIds.flatMap(id => areaNames(id, dir)), open: typeof open === "string" ? open : undefined, live: live(), ...(options.parents ? { parents: options.parents() } : {}) });
	const kept = { status: 503, body: { error: KEPT } };
	const sent = (t: Target, extra: Record<string, unknown> = {}) => ({ status: 200, body: { ok: true, to: t.name, ...extra } });

	return {
		initial: () => [["foryou", forYou()]],
		summary: () => ({}),
		// One screen state (11-10): the 4u strip is the Mac-built foryou part, in every session (12-05). A snapshot that came
		// without it (no TUI, an older plugin) gets it here, still on the Mac, so the page never builds its own strip.
		session: (_id, snap) => {
			const screen: any[] = Array.isArray(snap?.screen) ? snap.screen : [];
			const strip = screen.some(r => r?.kind === "foryou") ? undefined : shownStrip(dir);
			return strip && strip.count ? { screen: [...screen, { kind: "foryou", foryou: strip }] } : undefined;
		},
		// A session joining can add a "Send to" button to the card.
		sessionJoined: () => onProactive(),
		close: () => { unwatchFile(inbox, onProactive); unwatchFile(memLog, onProactive); unwatchFile(liveFile, onProactive); clearInterval(wake); if (g.__phiForYouWake === wake) g.__phiForYouWake = undefined; },
		async route(method, path, body) {
			if (method === "GET" && path === "/api/foryou") return { status: 200, body: forYou() };
			// The intake for outside senders (docs/method/4u-intake.md); the same function as scripts/4u.mjs.
			if (method === "POST" && path === "/api/foryou/intake") {
				try { const r = intake(await body().catch(() => ({})) ?? {}, dir); onProactive(); return { status: 200, body: r }; }
				catch (e) { return e instanceof IntakeError ? { status: 400, body: { error: e.message } } : { status: 500, body: { error: String((e as Error)?.message ?? e) } }; }
			}
			// Live strip: asks that came in mid-thread. reply/show go to the routed session; close drops it (undoable).
			// Do all: one turn for every waiting ask; rows clear as each is handled (loop made/closed, his reply).
			if (method === "POST" && path === "/api/foryou/live/all/do") {
				const list = readLive(dir), input = await body().catch(() => ({})) as any;
				if (!list.length) return { status: 200, body: { ok: true, count: 0 } };
				const t = target(list.map(a => a.id), input?.session);
				if (!t || !hub.queue(t.id, doAllPrompt(list))) return kept;
				return sent(t, { count: list.length });
			}
			// Drop on brook's word (long-press select on the phone): the item is closed ("brook ×"), restore reopens it.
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
				if (liveMatch[2] === "close") {
					if (!dropLive(liveMatch[1], dir, Date.now(), true)) return { status: 404, body: { error: "no such ask" } };
					hub.publish("foryou", forYou());
					return { status: 200, body: { ok: true } };
				}
				if (!readLive(dir).some(a => a.id === liveMatch[1])) return { status: 404, body: { error: "no such ask" } };
				const input = await body().catch(() => ({})) as any, t = target([liveMatch[1]], input?.session);
				if (!t) return kept;
				const a = takeLive(liveMatch[1], dir);
				if (!a) return { status: 404, body: { error: "no such ask" } };
				// His own words from the input (a pick he edited before sending) ride along as the instruction.
				const own = liveMatch[2] === "reply" ? String(input?.text ?? "").replace(/\s+/g, " ").trim().slice(0, 2000) : "";
				if (!hub.queue(t.id, livePrompt(a, liveMatch[2] as "reply" | "show") + (own ? `\nbrook's instruction: ${own}` : ""))) { restoreLive(a.id, dir); return kept; }
				hub.publish("foryou", forYou());
				return sent(t);
			}
			// Filtered: every judged batch, bring one back (to the open session), per-chat always show / always mute.
			if (method === "GET" && path === "/api/foryou/filtered") return { status: 200, body: filteredView(dir) };
			// The feed log (brook 11-15): every batch with its verdict and what 4u did; feedback for the filter.
			if (method === "GET" && path === "/api/filter-log") return { status: 200, body: filterLog(dir) };
			if (method === "POST" && path === "/api/filter-log/feedback") {
				const input = await body();
				if (typeof input?.batch !== "string" || !(input.label === "should-pass" || input.label === "noise")) return { status: 400, body: { error: "batch and label (should-pass, noise) needed" } };
				return addFeedback(input.batch, input.label, dir).ok ? { status: 200, body: { ok: true } } : { status: 404, body: { error: "no such batch" } };
			}
			const backMatch = method === "POST" && path.match(/^\/api\/foryou\/filtered\/([A-Za-z0-9_-]{1,300})\/back$/);
			if (backMatch) {
				const input = await body().catch(() => ({})) as any, t = target([], input?.session);
				if (!t) return { status: 503, body: { error: "Open a session first: a brought-back batch goes to the session you have open." } };
				const r = bringBack(backMatch[1], dir);
				if (!r) return { status: 404, body: { error: "no such batch" } };
				return hub.queue(t.id, r.prompt) ? sent(t) : kept;
			}
			if (method === "POST" && path === "/api/foryou/filtered/rule") {
				const input = await body();
				if (typeof input?.sourceKey !== "string" || !/^[a-z-]+:[^\s]{1,200}$/.test(input.sourceKey) || !isRule(input.rule)) return { status: 400, body: { error: "sourceKey and rule (show, mute, none) needed" } };
				return { status: 200, body: { rules: setRule(input.sourceKey, input.rule, dir) } };
			}
			// A post's person photo or app badge, as JSON so it passes the relay. 404 = initials / no badge.
			if (method === "GET" && /^\/api\/foryou\/avatar\/[A-Za-z0-9_-]{1,400}$/.test(path)) return avatarRoute(path);
			// Memory: what 4u learned, readable and removable by brook. Only the memory folder.
			// brook 12-01: the People list (foryou.db people), searched on the phone.
			if (method === "GET" && path === "/api/foryou/people") return { status: 200, body: { people: listPeople(dir) } };
			if (method === "GET" && path === "/api/foryou/memory") return { status: 200, body: memoryView(pdir) };
			if (method === "POST" && path === "/api/foryou/memory/edit") {
				const input = await body().catch(() => ({})) as any;
				const ok = typeof input?.card === "string" && typeof input?.line === "string" && typeof input?.text === "string" && editMemoryLine(pdir, input.card, input.line.slice(0, 2000), input.text.slice(0, 2000));
				onProactive();
				return ok ? { status: 200, body: { ok: true } } : { status: 404, body: { error: "line not found" } };
			}
			if (method === "POST" && path === "/api/foryou/memory/seen") { markMemorySeen(pdir); onProactive(); return { status: 200, body: { ok: true } }; }
			if (method === "POST" && path === "/api/foryou/memory/remove") {
				const input = await body().catch(() => ({})) as any;
				const ok = typeof input?.card === "string" && typeof input?.line === "string" && removeMemoryLine(pdir, input.card, input.line.slice(0, 2000));
				onProactive();
				return ok ? { status: 200, body: { ok: true } } : { status: 404, body: { error: "line not found" } };
			}
			// Multi-select (brook 11-03): one answer for several cards and asks = ONE message, listing every loop id and his
			// instruction once, to the routed session; nothing is taken when nothing can take it.
			if (method === "POST" && path === "/api/foryou/batch") {
				const input = await body().catch(() => ({})) as any;
				const own = String(input?.text ?? "").replace(/\s+/g, " ").trim().slice(0, 2000);
				const items = (Array.isArray(input?.items) ? input.items : []).filter((x: any) => x && /^[A-Za-z0-9_-]{1,40}$/.test(String(x.id)) && (x.kind === "card" || x.kind === "live")).slice(0, 50);
				if (!items.length) return { status: 400, body: { error: "nothing selected" } };
				const t = target(items.map((x: any) => String(x.id)), input?.session);
				if (!t) return kept;
				const parts: string[] = [], ids: string[] = [], gone: string[] = [], taken: string[] = [];
				for (const x of items) {
					if (x.kind === "live") { const a = takeLive(x.id, dir); if (!a) { gone.push(x.id); continue; } taken.push(a.id); ids.push(`live ask ${a.sourceKey}`); parts.push(livePrompt(a, "reply")); continue; }
					const it = forYouRows(dir).find(r => r.id === x.id && r.kind === "card");
					if (!it) { gone.push(x.id); continue; }
					ids.push(`item ${x.id}`); parts.push(it.gist);
				}
				if (parts.length && !hub.queue(t.id, batchPrompt(ids, own, parts))) { for (const id of taken) restoreLive(id, dir); onProactive(); return kept; }
				onProactive(); hub.publish("foryou", forYou());
				return sent(t, { sent: ids.length, gone });
			}
			// × on an item (phone or Mac): removed, logged, undoable with /restore. "card" with answer no is the old phone path.
			const m = method === "POST" && path.match(/^\/api\/foryou\/([A-Za-z0-9_-]{1,40})\/(dismiss|done|card)$/);
			if (!m) return undefined;
			const input = m[2] === "card" ? await body() : undefined;
			if (m[2] === "card" && input?.answer !== "no") return { status: 400, body: { error: "an item is plain text now: put it in the input" } };
			const ok = removeItem(m[1], "brook ×", dir);
			onProactive();
			return ok ? { status: 200, body: { ok } } : { status: m[2] === "card" ? 409 : 404, body: { error: "already handled" } };
		},
	};
};

// The public hub API (core/hub-plugin.ts): the hub service finds this file and loads these.
export const hub = forYouHub();
export const relay: RelayRule = (path, method) => forYouRelayAllowed(path, method);
