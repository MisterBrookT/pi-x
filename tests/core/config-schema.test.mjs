// @area health @speed commit
// @passes-on-base 2026-12-27: also allows writeDensity, which phi #406 adds; the rule is unchanged
// brook 2026-12-06 (handoff "routing + config" PR 2, approved): "One schema for ~/.phi/config.json: strict loading, one
// defaults file in the repo checked against the schema, the docs table generated from the schema, a test per key that
// flips it". Items: 1 knobs are nested typed keys with fixed value sets (no dotted string keys); 2 models are
// {provider, family, version: "newest" | <id>}; 9 an unreadable config.json refuses to start naming the problem (no silent
// "no accounts"); 10 the defaults spread through the code come from the one defaults file.
import "../account/phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execSync } from "node:child_process";

const H = process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-schema-"));
const root = new URL("../../", import.meta.url).pathname;
const C = await import("../../plugins/core/config.ts");
const S = await import("../../plugins/core/config-schema.ts");
const ours = await import("../../plugins/shared/config.ts"); // pi-x's own reader; C is phi's
let bump = 1;
const put = obj => { const p = join(H, "config.json"); writeFileSync(p, typeof obj === "string" ? obj : JSON.stringify(obj)); utimesSync(p, new Date(), new Date(Date.now() + 1000 * bump++)); };


test("strict: wrong values are refused with the path named; a missing key takes the default", () => {
	const bad = (raw, re) => assert.throws(() => C.parseConfig(raw), re);
	bad({ knobs: { subagents: { closeAfterSeconds: -1 } } }, /knobs\.subagents\.closeAfterSeconds: must be a whole number 0-86400/);
	bad({ knobs: { health: { days: ["Mon", "Mon"] } } }, /knobs\.health\.days: has a repeat/);
	bad({ knobs: { health: { days: ["1-5"] } } }, /knobs\.health\.days\[0\]: must be one of Sun/);
	bad({ models: { main: { provider: "phi-anthropic", family: "opus" } } }, /models\.main\.version: missing/);
	bad({ accounts: [{ label: "a" }] }, /accounts\[0\]\.id: missing/);
	bad({ remote: { transports: ["pigeon"] } }, /remote\.transports\[0\]: must be one of cloudflare, tailscale/);
	assert.deepEqual(C.parseConfig({}), C.configDefaults());
});

// One flip per key: a valid non-default value reaches the reader that uses it.
const FLIPS = {
	"knobs.health.evening.from": ["20:00", async () => (await import("../../plugins/health/rules.ts")).loadConfig().evening[0]],
	"knobs.health.evening.until": ["06:00", async () => (await import("../../plugins/health/rules.ts")).loadConfig().evening[1]],
	"knobs.health.days": [["Sat"], async () => (await import("../../plugins/health/rules.ts")).loadConfig().days, [6]],
	"knobs.ui.aboveInput": [["waits", "jobs", "health"], async () => (await import("../../plugins/core/screen-state.ts")).PLACE().health, "aboveInput", { "knobs.ui.footer": ["talk"] }],
	"knobs.ui.footer": [["talk", "health", "jobs"], async () => (await import("../../plugins/core/screen-state.ts")).PLACE().jobs, "footer", { "knobs.ui.aboveInput": ["waits"] }],
	"knobs.reload.afterDeploy": ["off", async () => C.readConfig().knobs.reload.afterDeploy],
	"knobs.subagents.thinking": ["same", async () => (await import("../../plugins/subagents/simple-subagent.ts")).childModel(undefined, { model: { provider: "a", id: "claude-opus-5-5" }, thinking: "high", available: [] }, "worker"), "a/claude-opus-5-5:high"],
	"knobs.subagents.closeAfterSeconds": [5, async () => C.readConfig().knobs.subagents.closeAfterSeconds],
	...Object.fromEntries(S.ROLES.map(r => [`models.${r}`, [{ provider: "x-prov", family: "zeta", version: "zeta-9" }, async () => (await import("../../plugins/shared/models.ts")).modelFor(r, []), "x-prov/zeta-9"]])),
	"accounts": [[{ id: "z", label: "Z" }], async () => (await import("../../plugins/account/accounts.ts")).inventory().map(a => a.id), ["z"]],
	...Object.fromEntries(["switch_when_locked_out"].map(k => [`routing.provider.${k}`, [true, async () => (await import("../../plugins/account/routing-spec.ts")).routingSpec().provider[k]]])),
	...Object.fromEntries(["keep_while_working", "spread_new_session", "spread_new_subagent", "next_on_limit"].map(k => [`routing.account.${k}`, [false, async () => (await import("../../plugins/account/routing-spec.ts")).routingSpec().account[k]]])),
	"routing.account.skip_below_percent": [20, async () => (await import("../../plugins/account/routing-spec.ts")).routingSpec().account.skip_below_percent],
	"foryou.me": ["小 brook", async () => (await import("../../plugins/foryou/settings.ts")).foryouConfig().me],
	"foryou.intervalSec": [120, async () => (await import("../../plugins/foryou/settings.ts")).foryouConfig().intervalSec],
	"foryou.wechatWorkGroups": [["Lab"], async () => (await import("../../plugins/foryou/settings.ts")).foryouConfig().wechatWorkGroups],
	"foryou.sources": [[{ kind: "gmail", id: "inbox", name: "Gmail" }], async () => (await import("../../plugins/foryou/settings.ts")).watchingCount(), 1],
	"remote.transports": [["tailscale"], async () => (await import("../../plugins/remote/transports/index.ts")).remoteConfig().transports],
	"remote.cloudflare.origin": ["https://rc.example", async () => (await import("../../plugins/remote/transports/cloudflare/index.ts")).cloudflareOrigin()],
	"remote.tailscale.socket": ["/tmp/ts.sock", async () => (await import("../../plugins/remote/transports/tailscale/cli.ts")).tailscaleSocket(C.readConfig().remote.tailscale)],
	"remote.tailscale.owner": ["me@example.com", async () => C.readConfig().remote.tailscale.owner],
	"remote.theme.light": ["glass-dark", async () => (await import("../../plugins/remote/web/themes/theme-hub.ts")).autoThemes().light],
	"agents.workflows": [true, async () => (await import("../../plugins/agents/settings.ts")).workflowsOn()],
	"remote.theme.dark": ["glass-light", async () => (await import("../../plugins/remote/web/themes/theme-hub.ts")).autoThemes().dark],
};
const nest = (path, v, into = {}) => { const ks = path.split("."); let o = into; for (const k of ks.slice(0, -1)) o = o[k] ??= {}; o[ks.at(-1)] = v; return into; };

test("item 9: at start an unreadable or bad config.json is refused with the problem named, never 'no accounts'", async () => {
	const acc = await import("../../plugins/account/accounts.ts");
	process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-schema-start-")); // a process that never loaded a good file
	const put = v => writeFileSync(join(process.env.PHI_HOME, "config.json"), v === undefined ? "{}" : typeof v === "string" ? v : JSON.stringify(v));
	put("{ not json"); assert.throws(() => acc.inventory(), /config\.json is not valid JSON/);
	assert.match(ours.configProblem(), /not valid JSON/);
	process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-schema-start-"));
	put({ accounts: "x" }); assert.throws(() => acc.inventory(), /config\.json accounts: must be a list/);
	process.env.PHI_HOME = H;
});

test("item 10: defaults spread in code come from the defaults file", async () => {
	const d = C.configDefaults();
	assert.deepEqual(ours.configDefaults().models, d.models);
	assert.deepEqual((await import("../../plugins/account/routing-spec.ts")).ROUTING_DEFAULTS, d.routing);
	assert.deepEqual((await import("../../plugins/remote/transports/index.ts")).DEFAULT_TRANSPORTS, d.remote.transports);
	assert.deepEqual((await import("../../plugins/remote/web/themes/theme-hub.ts")).autoThemes(), d.remote.theme);
});

// Item 4: config.json is hand-edited only; accounts changes go through accounts-cli (a clean edit). No other code writes it.
// brook 12-13 (base inspector PR 3): Settings > Inspector writes `inspector` through writeInspectorTabs (base hub route).
test("item 4: the only code writes of config.json are writeAccounts (accounts-cli, the phone's Remove) and writeInspectorTabs", () => {
	const src = f => readFileSync(root + f, "utf8");
	assert.deepEqual(Object.keys(ours).filter(k => /write|patch|set/i.test(k)), ["writeAccounts"]);
	// phi #406 adds writeDensity (Settings > Appearance > Density, one value in config/settings.json).
	assert.deepEqual(Object.keys(C).filter(k => /write|patch|set/i.test(k) && k !== "writeDensity"), ["writeAccounts", "writeInspectorTabs"]);
	const callers = ["plugins/account/accounts.ts", "plugins/account/accounts-cli.ts"];
	for (const f of callers) assert.match(src(f), /writeAccountList\(/, f);
	const storage = ["plugins/account/store.ts", "plugins/account/native-store.ts", "plugins/account/phi-host.ts", "plugins/shared/config.ts"];
	assert.match(src("plugins/account/phi-host.ts"), /writeAccounts\(list/);
	const others = execSync("git grep -l -E 'writeAccounts|writeAccountList|writeInspectorTabs|configPath\\(' -- 'plugins/*.ts' 'scripts/*.mjs'", { cwd: root, encoding: "utf8" }).trim().split("\n")
		.filter(f => !["plugins/core/config.ts", "plugins/remote/hub/inspector-routes.ts", ...callers, ...storage, "scripts/migrate-config.mjs"].includes(f));
	assert.deepEqual(others, [], "nothing else reaches the file");
});
