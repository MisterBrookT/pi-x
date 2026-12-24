#!/usr/bin/env node
// The model roles as JSON, for phi's Roles tab: phi runs this and never imports this package.
//   model-roles.mjs read [--session <id>]
//   model-roles.mjs set --role <role> --list '<JSON array, or null for auto>' [--session <id>]
// Both print one JSON object: {roles, auto, defaults, families, models, thinking}, plus `error` when models.yaml cannot be read.
// Exit 0 = done (after set: the new state). Exit 2 = refused, nothing saved: only {"error": "<text for the page>"}. Exit 1 = crashed.
import { phiHome } from "../plugins/shared/phi-home.ts";
import { bindRoleHome } from "../plugins/shared/role-models.ts";
import { modelRolesBody, saveRole } from "../plugins/model-roles/seen.ts";

const print = (body, code = 0) => { process.exitCode = code; process.stdout.write(`${JSON.stringify(body)}\n`); };
const [op, ...args] = process.argv.slice(2), given = {};
let bad = op === "read" || op === "set" ? undefined : `unknown command ${op ?? ""}`.trim();
for (let i = 0; i < args.length && !bad; i += 2) {
	const name = /^--(session|role|list)$/.exec(args[i])?.[1];
	if (!name) bad = `unknown flag ${args[i]}`; else if (args[i + 1] === undefined) bad = `${args[i]} needs a value`; else given[name] = args[i + 1];
}
if (!bad && given.session !== undefined && !/^[\w-]{1,80}$/.test(given.session)) bad = "session must be a session id";
let list;
if (!bad && op === "set") try { list = JSON.parse(given.list); } catch { bad = "list must be an array of up to 20 models, or null for auto"; }
bindRoleHome(phiHome);
if (bad) print({ error: bad }, 2);
else if (op === "read") print(await modelRolesBody(given.session));
else { const r = await saveRole({ role: given.role, list }, given.session); print(r, "roles" in r ? 0 : 2); }
