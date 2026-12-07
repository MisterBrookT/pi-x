#!/usr/bin/env node
// brook 11-20: replay one past 4u round through the current prompt.md, dry (the live db is never written).
// Rebuilds the round as it was: its messages (from foryou.db messages, by round) and the items open when it started,
// on a copy of foryou.db in a temp dir, then one model call; prints the verdict and what applying it would do.
//   node scripts/foryou-replay.mjs <round id> [--model <model>] [--prompt <file>] [--show-prompt]
import { execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const args = process.argv.slice(2), opt = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const rid = Number(args[0]);
if (!rid) { console.error("usage: foryou-replay.mjs <round id> [--model m] [--prompt file] [--show-prompt]"); process.exit(1); }
const live = process.env.PHI_PROACTIVE_DIR || join(process.env.HOME, ".phi", "proactive");
const dir = mkdtempSync(join(tmpdir(), "fy-replay-"));
const src = new DatabaseSync(join(live, "foryou.db"), { readOnly: true });
src.exec(`VACUUM INTO '${join(dir, "foryou.db")}'`); src.close();
if (existsSync(join(live, "prompt.md"))) copyFileSync(join(live, "prompt.md"), join(dir, "prompt.md"));
const db = await import("../plugins/foryou/db.ts"), round = await import("../plugins/foryou/round.ts");
const d = db.db(dir), r = d.prepare("SELECT * FROM rounds WHERE id=?").get(rid);
if (!r) { console.error(`no round ${rid}`); process.exit(1); }
// State as of the round's start: items created before it, open then (closed later or never). Its own adds are not there yet.
d.prepare("DELETE FROM items WHERE created >= ?").run(r.started);
d.prepare("UPDATE items SET status='open', closed='', closed_why='' WHERE closed > ?").run(r.started);
d.prepare("DELETE FROM messages WHERE round >= ? AND round != ?").run(rid, rid);
const msgs = d.prepare("SELECT * FROM messages WHERE round=? ORDER BY source_key, time").all(rid);
const batches = [];
for (const m of msgs) {
	let b = batches.find(x => x.sourceKey === m.source_key);
	if (!b) batches.push(b = { source: m.source, sourceKey: m.source_key, fresh: [], context: [] });
	b.fresh.push({ id: m.id, time: m.time, sender: m.sender, text: m.text });
}
d.prepare("UPDATE messages SET item_id='' WHERE round=?").run(rid);
const { foryouConfig } = await import("../plugins/foryou/proactive.ts"), cfg = foryouConfig(); // config.json foryou (brook 12-06)
const model = opt("--model") ?? cfg.model, template = opt("--prompt") ? readFileSync(opt("--prompt"), "utf8") : round.readPromptTemplate(dir);
const open = db.openItems(dir), at = new Date(r.started);
const prompt = round.roundPrompt({ me: cfg.me ?? "brook", memory: "", batches, open, now: at.toString(), nowMs: at.getTime(), template,
	closed: db.recentClosed(30, dir, r.started), lastMsgs: id => db.itemMessages(id, 3, dir),
	lines: db.activeLines(dir), closedOfLine: l => db.recentClosed(5, dir, r.started, l) });
if (args.includes("--show-prompt")) console.log(prompt + "\n-----");
console.log(`round ${rid} (${r.started}), prompt ${round.promptHash(template)}, model ${model}: ${msgs.length} msgs in ${batches.length} chats, ${open.length} open items`);
const call = () => new Promise((ok, bad) => {
	const c = execFile("pi", ["-p", "--no-session", "-nt", "-ne", "--model", model, "--thinking", "low"], { maxBuffer: 1 << 22, timeout: 180_000 }, (e, out) => e ? bad(e) : ok(out));
	c.stdin.end(prompt);
});
// Same as the daemon: an unparseable (e.g. empty) reply is asked once more.
let raw = await call();
if (!round.parseRound(raw)) { console.log(`reply unparseable (${raw.trim().slice(0, 80) || "empty"}), asking once more`); raw = await call(); }
if (args.includes("--raw")) console.log(raw);
const v = round.parseRound(raw);
if (!v) { console.error(`bad reply: ${raw.slice(0, 400)}`); process.exit(1); }
const title = id => open.find(i => i.id === id)?.title ?? "?";
for (const o of v.lines) console.log(`# line  ${JSON.stringify(o)}`);
for (const a of v.add) console.log(`+ add   [${a.source_key}] line ${a.line ?? "-"} ${a.who ?? ""}: ${a.title}  expires ${a.expires ?? "(default 1 h)"}  msgs ${a.msg_ids.join(",")}`);
for (const m of v.merge) console.log(`~ merge ${m.item_id} (${title(m.item_id)}) <- ${m.msg_ids.join(",")}${m.line ? `  line ${m.line}` : ""}${m.expires !== undefined ? `  expires ${m.expires || "never"}` : ""}`);
for (const u of v.update) console.log(`~ upd   ${u.item_id} (${title(u.item_id)}) ${u.title ?? ""}${u.line ? ` line ${u.line}` : ""}${u.expires !== undefined ? `  expires ${u.expires || "never"}` : ""}`);
for (const c of v.close) console.log(`- close ${c.item_id} (${title(c.item_id)}): ${c.why}`);
const res = round.applyRound(v, batches, rid, dir);
console.log(`lines after: ${db.activeLines(dir).map(l => `${l.id}(${l.open} open)`).join(" ")}; ops applied: ${res.lineOps.map(o => db.lineOpTitle(o, dir)).join("; ") || "none"}`);
const later = new Date(at.getTime() + 2 * 3_600_000).toISOString();
console.log(`expired by ${later} (2 h on): ${db.expireItems(dir, later).map(id => `${id} (${db.getItem(id, dir).title})`).join("; ") || "none"}`);
db.closeDb(dir);
