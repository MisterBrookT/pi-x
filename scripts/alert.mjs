#!/usr/bin/env node
// brook 12-10: deliver a watchdog/health alert to the session that owns it (plugins/chat/alert.ts).
// Exit 0 ok, 2 bad args, 1 phi failure. stdout: one JSON line {status, to, started?}.
import { deliverAlert, AlertError } from "../plugins/chat/alert.ts";

const USAGE = `Usage: alert.mjs send  --to <session> --from <sender> --key <k> --text "<line>"
       alert.mjs fixed --to <session> --from <sender> --key <k> [--text "<line>"]`;
const bad = (m) => { process.stderr.write(`${m}\n${USAGE}\n`); process.exit(2); };
const [op, ...args] = process.argv.slice(2);
if (op !== "send" && op !== "fixed") bad(`unknown command ${op ?? ""}`);
const r = { fixed: op === "fixed" }, names = { "--to": "to", "--from": "from", "--key": "key", "--text": "text" };
for (let i = 0; i < args.length; i++) { const a = args[i], v = args[++i]; if (v === undefined) bad(`${a} needs a value`); if (!names[a]) bad(`unknown flag ${a}`); r[names[a]] = v; }
try { process.stdout.write(`${JSON.stringify(await deliverAlert(r))}\n`); }
catch (e) { if (e instanceof AlertError) bad(e.message); process.stderr.write(`alert: ${e?.message ?? e}\n`); process.exit(1); }
