#!/usr/bin/env node
// Resolve an existing outside notice. Exit 0 ok, 2 refused/bad args, 1 Phi failure.
import { intake, IntakeError } from "../plugins/foryou/intake.ts";
import { ADD_REFUSED } from "../plugins/foryou/db.ts";

const USAGE = 'Usage: 4u.mjs resolve --source <s> --key <k> [--why "..."]';
const bad = (m) => { process.stderr.write(`${m}\n${USAGE}\n`); process.exit(2); };
const [op, ...args] = process.argv.slice(2);
if (op === "add") bad(ADD_REFUSED);
if (op !== "resolve") bad(`unknown command ${op ?? ""}`);
const r = { op };
const names = new Map([["--source", "source"], ["--key", "key"], ["--why", "why"]]);
for (let i = 0; i < args.length; i++) {
	const a = args[i], v = args[++i], name = names.get(a);
	if (v === undefined) bad(`${a} needs a value`);
	if (!name) bad(`unknown flag ${a}`);
	r[name] = v;
}
try { process.stdout.write(`${JSON.stringify(intake(r))}\n`); }
catch (e) { if (e instanceof IntakeError) bad(e.message); process.stderr.write(`4u: ${e?.message ?? e}\n`); process.exit(1); }
