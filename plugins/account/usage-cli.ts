#!/usr/bin/env node
// usage-cli [hours=24] [trigger|session|model|account]: which triggers (or sessions, models, accounts) burn the most tokens.
import { bindAccountHost } from "./store.ts";
import { phiStore } from "./phi-host.ts";
import { quotas, read, summarize } from "./usage.ts";
import { currentKey } from "../shared/provider-ids.ts";

bindAccountHost(phiStore()); // a Phi tool: reads Phi's event log and phi.db

if (process.argv[2] === "backfill-log") { const { backfillLog } = await import("./usage.ts"); console.log(`copied ${backfillLog()} turns into the event log`); process.exit(0); }
if (process.argv[2] !== undefined && !Number.isFinite(Number(process.argv[2]))) { console.log("usage: usage-cli [hours=24] [trigger|part|session|model|account]  |  usage-cli backfill-log"); process.exit(process.argv[2] === "--help" ? 0 : 1); }
const hours = Number(process.argv[2] ?? 24), by = (process.argv[3] ?? "trigger") as "trigger" | "part" | "session" | "model" | "account";
const rs = read(undefined, Date.now() - hours * 3_600_000);
const key = { trigger: (r: any) => r.trigger, part: (r: any) => `${r.trigger} ${r.part ?? "unknown"}`, session: (r: any) => r.session, model: (r: any) => currentKey(`${r.provider}/${r.model}`), account: (r: any) => r.account ?? "unknown" }[by];
const k = (n: number) => n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n);
console.log(`Last ${hours} h, ${rs.length} turns, by ${by}`);
for (const r of summarize(rs, key)) console.log(`${r.key.padEnd(22)} ${k(r.total).padStart(7)}  ${(r.share * 100).toFixed(0).padStart(3)}%  ${r.turns} turns${r.unknownTurns ? `, ${r.unknownTurns} no count` : ""}  in ${k(r.input)}  cache ${k(r.cacheRead)}  out ${k(r.output)}${r.limited ? `  429 x${r.limited}` : ""}`);
console.log("\nAccounts (last seen by plugins/account):");
for (const q of quotas()) console.log(`${q.id.padEnd(22)} left ${q.left ?? "unknown"}%  5h reset ${q.fiveHourResetsAt?.slice(0, 16) ?? "unknown"}  7d reset ${q.sevenDayResetsAt?.slice(0, 16) ?? "unknown"}${q.coolUntil && Date.parse(q.coolUntil) > Date.now() ? `  cooling until ${q.coolUntil.slice(0, 16)}` : ""}`);
