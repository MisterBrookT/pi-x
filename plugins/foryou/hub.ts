// 4u's side of the phone hub: its list event, card fields on the 4u session, and /api/foryou routes.
import { doAllPrompt, dropLive, livePrompt, readLive, restoreLive, takeLive } from "./live-strip.ts";
import { bringBack, filteredView, isRule, setRule } from "./filtered.ts";
import { addFeedback, filterLog } from "./filter-log.ts";
import { watchFile, unwatchFile, readFileSync, writeFileSync, rmSync } from "node:fs";
import { forYouRows, forYouStrip, setFolded } from "./for-you-list.ts";
import { removeItem, restoreItem } from "./items.ts";
import { migrateFlat } from "./items.ts";
import type { HubPlugin } from "../core/hub-plugin.ts";
import { avatarFile, readFileOrUndefined, sourceIconFile } from "./avatarkit.ts";
import { paths as proactivePaths } from "./proactive.ts";
import { editMemoryLine, markMemorySeen, memoryUnseen, memoryView, removeMemoryLine } from "./proactive-memory.ts";
import { contextSections, coordinatorContext, startForYou, forYouSession, forYouView } from "./proactive-store.ts";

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
	method === "GET" && (path === "/api/foryou/filtered" || path === "/api/filter-log") || method === "POST" && path === "/api/filter-log/feedback" || method === "POST" && (path === "/api/foryou/filtered/rule" || /^\/api\/foryou\/filtered\/[A-Za-z0-9_-]{1,300}\/back$/.test(path)) ||
	method === "GET" && (path === "/api/foryou" || path === "/api/foryou/memory" || /^\/api\/foryou\/avatar\/[A-Za-z0-9_-]{1,400}$/.test(path)) || method === "POST" && (path === "/api/foryou/memory/seen" || path === "/api/foryou/memory/remove" || path === "/api/foryou/memory/edit") || method === "POST" && path === "/api/foryou/chat" || method === "POST" && /^\/api\/foryou\/[A-Za-z0-9_-]{1,40}\/(dismiss|done|card)$/.test(path) || method === "GET" && path === "/api/foryou/context" || method === "POST" && /^\/api\/foryou\/[A-Za-z0-9_-]{1,40}\/autonomy$/.test(path);

// One 4u list (11-10): rows brook just dropped on the Mac (5 s undo window) are hidden on every screen.
// The Mac TUI and the hub may be different processes, so the pending ids live in a small file.
// Parked loops come back by time, not by a file change; a minute is the smallest park unit.
const WAKE_MS = 60_000;
const pendingFile = (dir?: string) => `${proactivePaths(dir).dir}/pending-drop.json`;
export function setPendingDrop(ids: string[], dir?: string): void {
	try { if (ids.length) writeFileSync(pendingFile(dir), JSON.stringify(ids)); else rmSync(pendingFile(dir), { force: true }); } catch { /* best effort */ }
}
const pendingDrop = (dir?: string): string[] => { try { const v = JSON.parse(readFileSync(pendingFile(dir), "utf8")); return Array.isArray(v) ? v : []; } catch { return []; } };
/** The strip every screen shows: the Mac strip minus rows pending drop. */
export function shownStrip(dir?: string) {
	const m = forYouStrip(dir), hide = new Set(pendingDrop(dir)), rows = m.rows.filter(x => !hide.has(x.id));
	return { ...m, count: rows.length, rows };
}

export const forYouHub = (options: ForYouHubOptions = {}): HubPlugin => hub => {
	const dir = options.dir;
	const live = () => hub.liveSessions();
	// The page shows each loop with its real buttons and where each one goes (same as the card).
	const pdir = proactivePaths(dir).dir;
	// brook 11-10: open loops become flat items once (backups kept).
	try { migrateFlat(dir); } catch { /* the old list still reads */ }
	const forYou = () => ({ ...forYouView(dir), live: readLive(dir), macStrip: shownStrip(dir) });
	let knownItems = new Set(forYou().pending.map(i => i.id));
	const onProactive = () => {
		const view = forYou(), list = view.pending;
		hub.publish("foryou", view);
		for (const it of list) if (!knownItems.has(it.id) && !it.quiet) hub.notify({ title: "4u", body: it.title, session: forYouSession.id, tag: `foryou-${it.id}`, foryou: true });
		knownItems = new Set(list.map(i => i.id));
		hub.refreshSession(forYouSession.id);
	};
	const inbox = proactivePaths(dir).inbox, health = proactivePaths(dir).health, memLog = proactivePaths(dir).memoryLog;
	// One 4u hub per process: drop watchers leaked by earlier instances (a hub start that lost the port race, before ac9bca3).
	for (const f of [inbox, health, memLog, `${pdir}/live.json`, pendingFile(dir)]) unwatchFile(f);
	watchFile(pendingFile(dir), { interval: 1000 }, onProactive);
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
	const wake = g.__pixForYouWake = setInterval(() => { if (forYou().pending.some(i => !knownItems.has(i.id))) onProactive(); }, WAKE_MS);
	wake.unref();
	const failed = (error: unknown) => ({ status: 500, body: { error: `Could not start Pi: ${error instanceof Error ? error.message : String(error)}` } });

	return {
		initial: () => [["foryou", forYou()]],
		summary: () => ({}),
		session: (id, snap) => {
			if (id !== forYouSession.id) return undefined;
			// One screen state (11-10): the 4u strip is the Mac-built foryou part. A 4u snapshot that came without it (no TUI,
			// an older plugin) gets it here, still on the Mac, so the page never builds its own strip.
			const screen: any[] = Array.isArray(snap?.screen) ? snap.screen : [];
			const strip = screen.some(r => r?.kind === "foryou") ? undefined : shownStrip(dir);
			const extra = strip && strip.count ? { screen: [...screen, { kind: "foryou", foryou: strip }] } : {};
			return Object.keys(extra).length ? extra : undefined;
		},
		// A session joining can add a "Send to" button to the card.
		sessionJoined: id => { if (id !== forYouSession.id) onProactive(); },
		close: () => { unwatchFile(inbox, onProactive); unwatchFile(health, onProactive); unwatchFile(memLog, onProactive); unwatchFile(liveFile, onProactive); unwatchFile(foldMark, onProactive); unwatchFile(pendingFile(dir), onProactive); clearInterval(wake); if (g.__pixForYouWake === wake) g.__pixForYouWake = undefined; },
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
			// The feed log (brook 11-15): every batch with its verdict and what 4u did; feedback for the filter.
			if (method === "GET" && path === "/api/filter-log") return { status: 200, body: filterLog(dir) };
			if (method === "POST" && path === "/api/filter-log/feedback") {
				const input = await body();
				if (typeof input?.batch !== "string" || !(input.label === "should-pass" || input.label === "noise")) return { status: 400, body: { error: "batch and label (should-pass, noise) needed" } };
				return addFeedback(input.batch, input.label, dir).ok ? { status: 200, body: { ok: true } } : { status: 404, body: { error: "no such batch" } };
			}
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
						const it = forYouRows(dir).find(r => r.id === x.id && r.kind === "card");
						if (!it) { gone.push(x.id); continue; }
						ids.push(`item ${x.id}`); parts.push(it.gist);
					}
					if (parts.length) {
						const text = batchPrompt(ids, own, parts);
						if (!hub.queue(forYouSession.id, text)) await (options.start ?? startForYou)(text);
					}
				} catch (error) { onProactive(); return failed(error); }
				onProactive(); hub.publish("foryou", forYou());
				return { status: 200, body: { ok: true, sent: ids.length, gone } };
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
