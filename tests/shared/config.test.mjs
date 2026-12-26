// @area tools @speed pr
// @passes-on-base 2026-12-27: density is phi's own key (phi #406); what our reader owns is unchanged
// brook 2026-12-25 ("do all, autonomous and ambitious": pi-x works without phi): "Give the pi-x repo its own reader for
// ~/.phi/config.json, so its plugins stop importing phi's core/config.ts, core/config-nodes.ts and core/installed-config.ts."
// One file, two programs: each checks only its own keys, keeps the other's on a write, and starts whatever else is in it.
import "../helpers/hermetic.mjs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { promisify } from "node:util";
import { configDefaults, configParts, configProblem, parseConfig, readConfig, readKnobs, writeAccounts } from "../../plugins/shared/config.ts";

const root = fileURLToPath(new URL("../..", import.meta.url)), plugins = join(root, "plugins");
process.env.PHI_PACKAGES = root; // phi's reader finds this repo's config parts
const phi = await import("../../plugins/core/config.ts");
const { leaves } = await import("../../plugins/core/config-schema.ts");
const run = promisify(execFile);
const home = raw => { const h = mkdtempSync(join(tmpdir(), "config-")); if (raw !== undefined) put(h, raw); return h; };
const file = h => join(h, "config.json");
const put = (h, raw) => writeFileSync(file(h), typeof raw === "string" ? raw : JSON.stringify(raw));
const get = (o, path) => path.split(".").reduce((v, k) => v?.[k], o);
const nest = (path, v) => path.split(".").reduceRight((inner, k) => ({ [k]: inner }), v);
/** The keys pi-x owns, out of phi's whole config. */
const PHI_KNOBS = ["ui", "page", "reload"], PHI_KEYS = ["remote", "release", "inspector", "sidebar", "density"];
const without = (o, keys) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
const owned = c => ({ ...without(c, PHI_KEYS), knobs: without(c.knobs, PHI_KNOBS) });
const ownedLeaves = leaves().filter(l => !PHI_KEYS.includes(l.path.split(".")[0]) && !PHI_KNOBS.some(k => l.path.startsWith(`knobs.${k}.`)));
const refusal = (parse, raw) => { try { parse(raw); } catch (e) { return e.message; } return undefined; };

// Every key pi-x owns, each with a value that is not its default.
const model = version => ({ provider: "x-prov", family: "zeta", version });
const FULL = {
	knobs: {
		health: { evening: { from: "20:00", until: "06:00" }, days: ["Sat"] },
		dev: { repos: [{ name: "a", slug: "o/a" }], issueRepo: "o/issues" },
		jobs: { warnGB: 1, killGB: 2, maxProcs: 10, heavySlots: 3, everySeconds: 5 },
		session: { folderExceptions: [{ cwd: "~/x", lead: "tools" }] },
		subagents: { thinking: "high", closeAfterSeconds: 5 },
		update: { reload: "now", follow: true, pin: true },
	},
	models: { main: model("zeta-1"), fallback: model("zeta-2"), "4u-round": model("zeta-3"), "helper-fallback": model("zeta-4"), search: model("zeta-5") },
	accounts: [{ id: "a" }, { id: "b", label: "B", email: "b@x.io", provider: "codex", dir: "/b", disabled: true }],
	routing: {
		provider: { switch_when_locked_out: true },
		account: { keep_while_working: false, spread_new_session: false, spread_new_subagent: false, next_on_limit: false, skip_below_percent: 20, prefer_first: ["a"], prefer_last: ["b"] },
	},
	foryou: { me: "x", meAliases: ["y"], intervalSec: 120, wechatWorkGroups: ["Lab"], sources: [{ kind: "gmail", id: "inbox", name: "Gmail", account: "a@x.io" }] },
	agents: { workflows: true },
};
const FOREIGN = { remote: { transports: ["tailscale"] }, release: { everyMin: 5 }, inspector: { cron: { running: false } } };

test("the static list holds every plugin's config part", async () => {
	const files = readdirSync(plugins).filter(n => !lstatSync(join(plugins, n)).isSymbolicLink() && existsSync(join(plugins, n, "config.ts")));
	const parts = (await Promise.all(files.map(async n => (await import(join(plugins, n, "config.ts"))).config))).filter(Boolean); // shared/config.ts is the reader, not a part
	assert.deepEqual(new Set(configParts), new Set(parts));
	assert.equal(configParts.length, parts.length);
});

test("no file gives the defaults, the same as phi's", () => {
	const h = home();
	assert.deepEqual(readConfig(h), configDefaults());
	assert.deepEqual(readConfig(h), owned(phi.readConfig(h)));
	assert.equal(configProblem(h), undefined);
	const base = JSON.parse(readFileSync(join(plugins, "core/config-defaults.json"), "utf8"));
	assert.deepEqual(configDefaults().accounts, base.accounts);
	assert.deepEqual(configDefaults().knobs.health, base.knobs.health);
});

test("phi's reader and ours give equal values for every key pi-x owns", () => {
	for (const { path } of ownedLeaves) {
		assert.notEqual(get(FULL, path), undefined, `the sample sets ${path}`);
		assert.notDeepEqual(get(FULL, path), get(configDefaults(), path), `${path} is not its default`);
	}
	const h = home({ ...FULL, knobs: { ...FULL.knobs, reload: { afterDeploy: "now" } }, ...FOREIGN });
	assert.deepEqual(readConfig(h), owned(phi.readConfig(h)));
	assert.equal(readConfig(h).accounts[0].label, "a", "no label = the id");
	// Each key alone: the rest stay the defaults.
	for (const { path } of ownedLeaves.filter(l => !l.path.startsWith("routing."))) {
		const raw = nest(path, get(FULL, path));
		assert.deepEqual(parseConfig(raw), owned(phi.parseConfig(raw)), path);
	}
});

test("a wrong value or an unknown key inside a key pi-x owns is refused with its path, in phi's words", async () => {
	const bad = [
		...ownedLeaves.map(l => nest(l.path, { bad: 1 })),
		{ knobs: 5 }, { knobs: { health: { evenin: {} } } }, { knobs: { health: { days: ["Mon", "Mon"] } } }, { knobs: { health: { evening: { from: "6pm" } } } },
		{ knobs: { subagents: { closeAfterSeconds: 1.5 } } }, { models: { main: { provider: "x", family: "y" } } },
		{ accounts: [{ label: "a" }] }, { accounts: [{ id: "a", nmae: "x" }] }, { foryou: { sources: [{ kind: "fax" }] } }, { agents: { x: 1 } }, { routing: { provider: {} } }, [],
	];
	for (const raw of bad) {
		const ours = refusal(parseConfig, raw);
		assert.match(ours ?? "accepted", /^config\.json \S+: /, JSON.stringify(raw));
		assert.equal(ours, refusal(phi.parseConfig, raw), JSON.stringify(raw));
	}
	assert.equal(refusal(parseConfig, { knobs: { jobs: { killGb: 1 } } }), "config.json knobs.jobs.killGb: unknown key");
	assert.throws(() => readConfig(home({ accounts: "x" })), /config\.json accounts: must be a list/);
	// phi alone (no pi-x parts) has its own copy of the accounts and evening rules.
	const own = bad.filter(r => r.accounts || r.knobs?.health);
	const js = `const { parseConfig } = await import(${JSON.stringify(join(plugins, "core/config.ts"))}); console.log(JSON.stringify(${JSON.stringify(own)}.map(r => { try { parseConfig(r); } catch (e) { return e.message; } return null; })));`;
	const { stdout } = await run(process.execPath, ["--input-type=module", "-e", js], { env: { ...process.env, PHI_PACKAGES: "" } });
	assert.deepEqual(own.map(r => refusal(parseConfig, r)), JSON.parse(stdout));
});

test("phi's keys and keys nobody knows never stop it, whatever they hold", () => {
	const h = home({ remote: 5, release: [], inspector: "x", later: { a: 1 }, models: { "later-role": 3 }, knobs: { ui: 1, page: null, reload: "x", later: 2, jobs: { killGB: 9 } } });
	assert.equal(configProblem(h), undefined);
	const c = readConfig(h);
	assert.equal(c.knobs.jobs.killGB, 9);
	assert.deepEqual([Object.keys(c).sort(), Object.keys(c.knobs).sort()], [Object.keys(configDefaults()).sort(), Object.keys(configDefaults().knobs).sort()], "only pi-x's keys come back");
	assert.deepEqual(c.models, configDefaults().models, "a model role of a plugin that is not installed");
});

test("a broken edit keeps the last good values and names the problem; the fix applies", () => {
	const h = home({ accounts: [{ id: "keep" }] });
	assert.equal(readConfig(h).accounts[0].id, "keep");
	put(h, '{"accounts": [');
	assert.equal(readConfig(h).accounts[0].id, "keep");
	assert.match(configProblem(h), /config\.json is not valid JSON/);
	put(h, { accounts: [{ id: "keep" }], agents: { workflow: true } });
	assert.equal(readConfig(h).accounts[0].id, "keep");
	assert.equal(configProblem(h), "config.json agents.workflow: unknown key");
	put(h, { accounts: [{ id: "next" }] });
	assert.deepEqual([readConfig(h).accounts[0].id, configProblem(h)], ["next", undefined]);
	assert.throws(() => readConfig(home("{ not json")), /config\.json is not valid JSON/, "a process that never loaded a good file");
	const real = process.env.PHI_HOME;
	process.env.PHI_HOME = home("{ not json");
	try { assert.deepEqual(readKnobs(), configDefaults().knobs, "a session still starts, with the default knobs"); }
	finally { process.env.PHI_HOME = real; }
	const dangling = home(); symlinkSync(join(dangling, "gone.json"), file(dangling));
	assert.throws(() => readConfig(dangling), /config\.json: ENOENT/, "a link to nothing is a problem, not an empty config");
});

test("writeAccounts changes accounts only: other keys, their order and a link stay", () => {
	const raw = { zeta: { any: [1] }, remote: { cloudflare: { origin: "https://rc.example" } }, accounts: [{ id: "a" }], knobs: { later: 1, ui: { footer: [] } }, agents: { workflows: true } };
	const h = home(), real = join(h, "real.json");
	writeFileSync(real, JSON.stringify(raw)); symlinkSync(real, file(h));
	writeAccounts([{ id: "b", label: "B" }], h);
	assert.equal(readFileSync(file(h), "utf8"), JSON.stringify({ ...raw, accounts: [{ id: "b", label: "B" }] }, null, 2) + "\n");
	assert.ok(lstatSync(file(h)).isSymbolicLink());
	assert.equal(statSync(real).mode & 0o777, 0o600);
	assert.deepEqual(readdirSync(h).sort(), ["config.json", "real.json"], "no temp file is left");
	assert.deepEqual(readConfig(h).accounts, [{ id: "b", label: "B" }]);
	const before = readFileSync(real, "utf8");
	assert.throws(() => writeAccounts([{ id: "no spaces" }], h), /accounts\[0\]\.id: must be id/);
	assert.equal(readFileSync(real, "utf8"), before);
	put(h, "{ broken"); assert.throws(() => writeAccounts([{ id: "c", label: "C" }], h), /not valid JSON; fix it, nothing was changed/);
	assert.equal(readFileSync(real, "utf8"), "{ broken");
	const none = home(); writeAccounts([{ id: "c", label: "C" }], none);
	assert.deepEqual(JSON.parse(readFileSync(file(none), "utf8")), { accounts: [{ id: "c", label: "C" }] });
});

test("without phi on disk it loads and works: nothing it imports is phi's", async () => {
	const seen = new Set(), todo = [join(plugins, "shared/config.ts"), join(plugins, "shared/models.ts")];
	for (let f; (f = todo.pop());) {
		if (seen.has(f)) continue;
		seen.add(f);
		for (const [, to] of readFileSync(f, "utf8").matchAll(/^(?:import|export)\s(?!type\b)[^;]*?from\s+"(\.[^"]+)"/gm)) todo.push(resolve(dirname(f), to));
	}
	const files = [...seen].map(f => relative(root, f));
	assert.deepEqual(files.filter(f => /^(\.\.|state\/|scripts\/|plugins\/(core|remote)\/)/.test(f)), []);
	const dir = home();
	writeFileSync(join(dir, "package.json"), '{"type":"module"}');
	for (const f of files) { mkdirSync(dirname(join(dir, f)), { recursive: true }); copyFileSync(join(root, f), join(dir, f)); }
	const js = `const c = await import(${JSON.stringify(join(dir, "plugins/shared/config.ts"))}); console.log(JSON.stringify(c.readConfig()));`;
	const { stdout } = await run(process.execPath, ["--input-type=module", "-e", js], { env: { ...process.env, PHI_HOME: home({ agents: { workflows: true } }) } });
	assert.deepEqual(JSON.parse(stdout), { ...configDefaults(), agents: { workflows: true } });
});
