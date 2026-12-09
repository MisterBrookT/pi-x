#!/usr/bin/env node
// brook 12-09: the 4u intake for outside senders. Contract: docs/method/4u-intake.md.
// Writes foryou.db in $PHI_PROACTIVE_DIR or ~/.phi/proactive. Exit 0 ok, 2 bad args, 1 phi failure.
import { intake, IntakeError } from "../plugins/foryou/intake.ts";

const USAGE = `Usage: 4u.mjs add --source <s> --key <k> --text "<line>" [--ref <r>]...
       4u.mjs resolve --source <s> --key <k> [--why "..."]`;
const bad = (m) => { process.stderr.write(`${m}\n${USAGE}\n`); process.exit(2); };
const [op, ...args] = process.argv.slice(2);
if (op !== "add" && op !== "resolve") bad(`unknown command ${op ?? ""}`);
const r = { op, refs: undefined };
const names = { "--source": "source", "--key": "key", "--text": "text", "--why": "why" };
for (let i = 0; i < args.length; i++) {
	const a = args[i], v = args[++i];
	if (v === undefined) bad(`${a} needs a value`);
	if (a === "--ref") (r.refs ??= []).push(v);
	else if (names[a] && !(op === "resolve" && a === "--text") && !(op === "add" && a === "--why")) r[names[a]] = v;
	else bad(`unknown flag ${a}`);
}
try { process.stdout.write(`${JSON.stringify(intake(r))}\n`); }
catch (e) { if (e instanceof IntakeError) bad(e.message); process.stderr.write(`4u: ${e?.message ?? e}\n`); process.exit(1); }
