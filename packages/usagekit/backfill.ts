#!/usr/bin/env node
// usagekit backfill [hours=24]: rebuild trigger-tagged usage from Pi session logs (read-only) and print the trigger table.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { fromSessionLog, summarize } from "./index.ts";

const hours = Number(process.argv[2] ?? 24), since = Date.now() - hours * 3_600_000, root = join(homedir(), ".pi/agent/sessions");
const rs = readdirSync(root).flatMap(d => { try { return readdirSync(join(root, d)).filter(f => f.endsWith(".jsonl")).map(f => join(root, d, f)); } catch { return []; } })
	.filter(f => statSync(f).mtimeMs >= since)
	.flatMap(f => { const lines = readFileSync(f, "utf8").split("\n"); const name = lines.map(l => { try { const e = JSON.parse(l); return e.type === "session_info" ? e.name : undefined; } catch { return undefined; } }).filter(Boolean).at(-1) ?? basename(f).slice(-14, -6); return fromSessionLog(lines, name); })
	.filter(r => Date.parse(r.at) >= since);
const k = (n: number) => n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n);
for (const by of ["trigger", "part", "session"] as const) {
	console.log(`\nLast ${hours} h from session logs, ${rs.length} responses, by ${by}`);
	for (const r of summarize(rs, x => by === "trigger" ? x.trigger : by === "part" ? `${x.trigger} ${x.part ?? "unknown"}` : x.session).slice(0, 15)) console.log(`${r.key.padEnd(22)} ${k(r.total).padStart(7)}  ${(r.share * 100).toFixed(0).padStart(3)}%  ${r.turns} resp${r.unknownTurns ? ` (${r.unknownTurns} no count)` : ""}  in ${k(r.input)}  cache ${k(r.cacheRead)}  out ${k(r.output)}${r.limited ? `  429 x${r.limited}` : ""}`);
}
