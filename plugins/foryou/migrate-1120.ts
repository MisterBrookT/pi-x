// brook 11-20 (minimal data model): one time, fold the old 4u side files into foryou.db / config.json, then move every
// old file into legacy-<date>/ (never deleted here). Cursors carry over exactly, so no message is forwarded twice.
//   state.json          kind:id, kind:id@t, kind:id#seen -> sources.cursor_id / cursor_time / seen; @tick, wechat#errors, parityDay -> meta
//   rules.json          -> config.json rules
//   filter-review.json  last -> meta review;  memory-seen.json at -> meta memory_seen
//   judgments.jsonl     kind "round" raw -> rounds.raw (by round id)
// Everything else listed in OLD is dead or replaced (live-held = recent "brook ×" closes; live-dropped/decisions = closed items).
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { db, getMeta, setCursor, setMeta, setRoundTrace } from "./db.ts";
import { paths } from "./proactive.ts";

/** @public used by tests via jiti */
export const OLD = ["state.json", "rules.json", "filter-review.json", "memory-seen.json", "judgments.jsonl", "health.json", "live-held.json", "live-dropped.jsonl",
	"decisions.jsonl", "filter-feedback.jsonl", "brought-back.json", "pending-drop.json", "card-ui.log", "list-folded", "flat-migrated", "launchd.out", "launchd.err",
	"live.json", "inbox.jsonl", "autoclosed.jsonl", "activity.jsonl", "status.json", "memory.md", "lines.json"];
const json = (f: string) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return undefined; } };

export function migrate1120(dir?: string, now = new Date()): { cursors: number; moved: string[]; legacy?: string } | undefined {
	const P = paths(dir);
	if (getMeta("migrated_1120", dir)) return undefined;
	const d = db(dir);
	let cursors = 0;
	d.exec("BEGIN");
	try {
		const st: Record<string, string> = json(join(P.dir, "state.json")) ?? {};
		for (const [k, v] of Object.entries(st)) {
			if (k.startsWith("@") || !k.includes(":") || k.endsWith("@t") || k.endsWith("#seen")) continue;
			setCursor(k, { id: String(v), ...(st[`${k}@t`] ? { time: String(st[`${k}@t`]) } : {}) }, dir); cursors++;
		}
		for (const [k, v] of Object.entries(st)) if (k.endsWith("#seen") && k.includes(":")) setCursor(k.slice(0, -5), { seen: String(v) }, dir);
		if (st["@tick"]) setMeta("tick", st["@tick"], dir);
		if (st["wechat#errors"]) setMeta("wechat_errors", st["wechat#errors"], dir);
		if (st.parityDay) setMeta("parity_day", st.parityDay, dir);
		const rules = json(join(P.dir, "rules.json"));
		if (rules && Object.keys(rules).length) { const c = json(P.config) ?? {}; c.rules = { ...rules, ...(c.rules ?? {}) }; writeFileSync(P.config, JSON.stringify(c, null, 2)); }
		const fr = json(join(P.dir, "filter-review.json")); if (fr?.last) setMeta("review", fr.last, dir);
		const ms = json(join(P.dir, "memory-seen.json")); if (ms?.at) setMeta("memory_seen", ms.at, dir);
		const jl = join(P.dir, "judgments.jsonl");
		if (existsSync(jl)) for (const l of readFileSync(jl, "utf8").split("\n")) {
			if (!l.includes('"kind":"round"')) continue;
			try { const j = JSON.parse(l); if (j.round && typeof j.raw === "string") setRoundTrace(j.round, { raw: j.raw }, dir); } catch { /* */ }
		}
		setMeta("migrated_1120", JSON.stringify({ at: now.toISOString(), cursors }), dir);
		d.exec("COMMIT");
	} catch (e) { d.exec("ROLLBACK"); throw e; }
	// Move the old files (and their old .bak copies) out of the way, after the db commit.
	const legacy = join(P.dir, `legacy-${now.toISOString().slice(0, 10)}`), moved: string[] = [];
	const isOld = (f: string) => OLD.includes(f) || OLD.some(o => f.startsWith(`${o}.`)) || /^config\.json\.(bak|before)/.test(f);
	for (const f of readdirSync(P.dir).filter(isOld)) { mkdirSync(legacy, { recursive: true }); renameSync(join(P.dir, f), join(legacy, f)); moved.push(f); }
	return { cursors, moved, ...(moved.length ? { legacy } : {}) };
}
