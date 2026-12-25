#!/usr/bin/env node
// The accounts as JSON, for phi's Settings page: phi runs this and never imports this package.
//   accounts.mjs list
//   accounts.mjs remove --id <id>     takes it off the list; its login and files stay
// Both print one JSON object: {accounts: [row]} (AccountRow in plugins/account/accounts.ts; after a remove, the new list).
// Exit 0 = done. Exit 2 = refused, nothing changed: only {"error": "<text for the page>"}. Exit 1 = crashed.
// Never a token or a key. `list` only reads; the one program it starts is macOS `security` (has a Claude login ended?).
import { accountRows } from "../plugins/account/account-rows.ts";
import { preloadLoginStates, removeRegistration } from "../plugins/account/accounts.ts";
import { phiStore } from "../plugins/account/phi-host.ts";
import { bindAccountHost, configProblem } from "../plugins/account/store.ts";

const print = (body, code = 0) => { process.exitCode = code; process.stdout.write(`${JSON.stringify(body)}\n`); };
const [op, ...args] = process.argv.slice(2);
bindAccountHost(phiStore());
const bad = op === "list" ? (args.length ? `unknown argument ${args[0]}` : undefined)
	: op !== "remove" ? `unknown command ${op ?? ""}`.trim()
	: args.length !== 2 || args[0] !== "--id" ? "remove needs --id <id>" : undefined;
const problem = bad ?? configProblem();
if (problem) print({ error: problem }, 2);
else if (op === "remove" && !removeRegistration(args[1])) print({ error: "Unknown account" }, 2);
else { await preloadLoginStates(); print({ accounts: accountRows() }); }
