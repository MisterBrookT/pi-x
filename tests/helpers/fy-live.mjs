// Seed live asks and model re-forwarding for strip tests.
import { randomUUID } from "node:crypto";
import { db, insertItem, mergeInto, openItems } from "../../plugins/foryou/db.ts";
import { readLive } from "../../plugins/foryou/live-strip.ts";

/** Later (×) holds that chat off the strip this long, so a re-forward does not bring it straight back. */
const LATER_MS = 3 * 3_600_000;
/** A chat is held while brook closed one of its rows with × (closed_why "brook ×") in the last LATER_MS. */
const heldAt = (sourceKey, dir) => { const r = db(dir).prepare("SELECT max(closed) AS t FROM items WHERE source_key=? AND closed_why='brook ×'").get(sourceKey); return r?.t ? Date.parse(r.t) : -Infinity; };

/** One open row per chat: a newer ask from the same chat updates that row. */
export function addLive(dir, a, now = Date.now()) {
	const title = (a.gist ?? a.why).replace(/\s+/g, " ").slice(0, 160);
	const ghost = { id: randomUUID().slice(0, 8), at: new Date(now).toISOString(), ...a, why: a.why.replace(/\s+/g, " ").slice(0, 160) };
	if (now - heldAt(a.sourceKey, dir) < LATER_MS) return ghost;
	const same = openItems(dir).find(i => i.source_key === a.sourceKey);
	if (same) { mergeInto(same.id, { refs: a.refs, title, urgency: a.urgent ? 1 : 0 }, dir); return readLive(dir).find(i => i.id === same.id); }
	const row = insertItem({ id: ghost.id, created: ghost.at, title, source: a.source, sourceKey: a.sourceKey, who: a.who || a.source.split(":").slice(1).join(":").trim() || a.source, verb: a.verb, refs: a.refs, urgency: a.urgent ? 1 : 0 }, dir, { kind: "direct-prompt" });
	return readLive(dir).find(i => i.id === row.id);
}
