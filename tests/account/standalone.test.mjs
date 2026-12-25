// @area models @speed commit
// brook 2026-12-22 (via tools): "decouple account/providers/model-roles from app for native Pi loading and use ... preserve
// routing and signed-in selection ... do not silently disable paths." and tools: "expose the active Codex home via
// pi.events.on('pi-extensions:codex-home:query', ...) from account registration".
// Rule: the account plugin loads in plain Pi, keeps its records in Pi's agent dir, routes on them exactly like under Phi,
// answers the Codex home query, and its runtime files import nothing from the Phi app.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = fileURLToPath(new URL("../..", import.meta.url));
const sdk = process.env.PI_TEST_SDK ?? "@earendil-works/pi-coding-agent";
const AGENT = mkdtempSync(join(tmpdir(), "acct-agent-"));
process.env.PI_CODING_AGENT_DIR = AGENT; process.env.HOME = AGENT; delete process.env.PHI_HOME; process.env.PHI_AGY = "";
const dir = join(AGENT, "extensions", "account");
const K = await import("../../plugins/account/accounts.ts");
const { bindAccountHost } = await import("../../plugins/account/store.ts");
const { default: account } = await import("../../plugins/account/index.ts");
const { routingSpec, ROUTING_DEFAULTS } = await import("../../plugins/account/routing-spec.ts");
const { accountOrder, reportAnswer, readEvents } = await import("../../plugins/account/route-log.ts");
bindAccountHost({});

const piWith = (events = new EventEmitter()) => ({ on() {}, events: { on: (e, f) => events.on(e, f), emit: (e, d) => events.emit(e, d) }, registerMessageRenderer() {}, registerVirtualModel() {}, registerCommand() {} });

test("Pi loads the account plugin without the Phi app", async t => {
	const { DefaultResourceLoader, SettingsManager } = await import(sdk);
	const agentDir = await mkdtemp(join(tmpdir(), "pi-account-"));
	t.after(() => rm(agentDir, { recursive: true, force: true }));
	const loader = new DefaultResourceLoader({ cwd: agentDir, agentDir, settingsManager: SettingsManager.inMemory(), noExtensions: true, additionalExtensionPaths: [join(root, "plugins/account/index.ts")] });
	await loader.reload();
	const { extensions, errors } = loader.getExtensions();
	assert.deepEqual(errors, []);
	assert.equal(extensions.length, 1);
});

test("with no config the default login is the one account; records go to the agent dir, never ~/.phi", () => {
	assert.deepEqual(K.inventory().map(a => a.id), ["own"]);
	K.recordUsage("own", { left: 40, resetsAt: "2099-01-01T00:00:00Z", fiveHourLeft: 40 });
	assert.equal(K.usage().own.left, 40);
	assert.equal(JSON.parse(readFileSync(join(dir, "state", "accounts-usage.json"), "utf8")).own.left, 40);
});

test("accounts come from <agent dir>/extensions/account/config.json; a bad file is refused, never an empty list", () => {
	writeFileSync(join(dir, "config.json"), JSON.stringify({ accounts: [{ id: "a", label: "A", configDir: join(AGENT, ".claude-a") }, { id: "cx", provider: "codex", dir: join(AGENT, ".codex-cx") }] }));
	assert.deepEqual(K.inventory().map(a => [a.id, a.label]), [["a", "A"], ["cx", "cx"]]);
	assert.deepEqual(K.accounts("codex").map(a => a.id), ["cx"]);
	K.removeRegistration("a");
	assert.deepEqual(JSON.parse(readFileSync(join(dir, "config.json"), "utf8")).accounts.map(a => a.id), ["cx"]);
	writeFileSync(join(dir, "config.json"), "{ not json");
	assert.throws(() => K.inventory(), /not valid JSON/);
	assert.throws(() => K.removeRegistration("cx"), /not valid JSON|fix it/);
	writeFileSync(join(dir, "config.json"), JSON.stringify({ accounts: [{ id: "a", label: "A" }, { id: "cx", provider: "codex", dir: join(AGENT, ".codex-cx") }], routing: { account: {} } }));
	assert.throws(() => routingSpec(), /routing\.provider|routing\.account/);
});

test("routing: the failure log and the account layer decide the same way as under Phi", () => {
	writeFileSync(join(dir, "config.json"), JSON.stringify({ accounts: [{ id: "a", label: "A", provider: "codex", dir: join(AGENT, ".codex-a") }, { id: "b", label: "B", provider: "codex", dir: join(AGENT, ".codex-b") }] }));
	for (const id of ["a", "b"]) { mkdirSync(join(AGENT, `.codex-${id}`), { recursive: true }); writeFileSync(join(AGENT, `.codex-${id}`, "auth.json"), "{}"); }
	assert.deepEqual(routingSpec(), ROUTING_DEFAULTS);
	const model = "phi-codex/gpt-6.2-sol";
	assert.deepEqual([...accountOrder(model, "codex", "s1")].sort(), ["a", "b"]);
	reportAnswer(model, "codex", "s1", "a", { kind: "limit", scope: "account", reset: Date.now() + 3600_000 });
	assert.equal(readEvents(K.inventory() && join(dir), Date.now()).length, 1, "the failure is in the plugin's own log");
	assert.deepEqual(accountOrder(model, "codex", "s1"), ["b"], "the limited account is skipped");
	reportAnswer(model, "codex", "s1", "b", { kind: "ok" });
	assert.equal(K.lastAccountUsed("s1", "codex"), "b", "the account that answered is remembered for the session");
});

test("the Codex home query answers with the first enabled Codex account's own dir", () => {
	const dirA = join(AGENT, ".codex-a");
	writeFileSync(join(dir, "config.json"), JSON.stringify({ accounts: [{ id: "x", label: "X" }, { id: "off", provider: "codex", dir: join(AGENT, "off"), disabled: true }, { id: "a", provider: "codex", dir: dirA }] }));
	const events = new EventEmitter();
	account(piWith(events));
	const bag = {}; events.emit("pi-extensions:codex-home:query", bag);
	assert.equal(bag.home, dirA);
	writeFileSync(join(dir, "config.json"), JSON.stringify({ accounts: [{ id: "x", label: "X" }] }));
	const none = {}; events.emit("pi-extensions:codex-home:query", none);
	assert.equal(none.home, undefined, "no Codex account: the caller uses CODEX_HOME or the CLI default");
});

test("under Phi the host's part replaces the files (kv, accounts, sign-in line) and nothing is written to the agent dir", () => {
	const kv = new Map(), signed = [];
	const events = new EventEmitter();
	events.on("phi:host:account", part => Object.assign(part, {
		home: () => join(AGENT, "phi-home"), kvGet: (k, f) => kv.has(k) ? kv.get(k) : f, kvSet: (k, v) => kv.set(k, v),
		logAdd() {}, logRead: () => [], accounts: () => [{ id: "phi", label: "Phi" }], writeAccounts() {}, configProblem: () => undefined,
		routing: () => undefined, signIn: id => { signed.push(id); return `phi-hub signin ${id}`; }, registerHub: () => signed.push("hub"),
	}));
	const before = readdirSync(join(dir, "state")).sort().map(f => [f, readFileSync(join(dir, "state", f), "utf8")]);
	account(piWith(events));
	try {
		assert.deepEqual(K.inventory().map(a => a.id), ["phi"]);
		K.recordUsage("phi", { left: 7 });
		assert.equal(kv.get("accounts-usage").phi.left, 7);
		assert.equal(K.signInCommand({ id: "phi" }), "phi-hub signin phi");
		assert.ok(signed.includes("hub"), "the accounts page is registered with the hub");
		assert.deepEqual(readdirSync(join(dir, "state")).sort().map(f => [f, readFileSync(join(dir, "state", f), "utf8")]), before, "no write leaked to the plain-Pi files");
	} finally { bindAccountHost({}); }
});

test("two sessions recording at once keep each other's updates (one lock per record)", async () => {
	const js = id => `const K = await import(${JSON.stringify(join(root, "plugins/account/accounts.ts"))}); for (let i = 0; i < 40; i++) { K.recordUsage(${JSON.stringify(id)}, { left: i }); K.recordAccountUsed("s-${id}-" + i, ${JSON.stringify(id)}); }`;
	const { spawn } = await import("node:child_process");
	const run = id => new Promise((ok, bad) => { const c = spawn(process.execPath, ["--input-type=module", "-e", js(id)], { env: { ...process.env, PI_CODING_AGENT_DIR: AGENT }, stdio: "inherit" }); c.on("exit", code => code === 0 ? ok() : bad(new Error(`child ${id} exit ${code}`))); });
	await Promise.all([run("p"), run("q"), run("r")]);
	for (const id of ["p", "q", "r"]) assert.equal(K.usage()[id].left, 39, `${id}: its last reading survived the others' writes`);
	const seats = Object.keys(K.sessionAccounts());
	assert.equal(seats.filter(k => /^s-[pqr]-/.test(k)).length, 120, "no session record was lost");
});

test("without a host the sign-in line is the official login command", () => {
	writeFileSync(join(dir, "config.json"), JSON.stringify({ accounts: [{ id: "a", label: "A", configDir: join(AGENT, ".claude-a") }] }));
	assert.match(K.signInCommand({ id: "a" }), /^CLAUDE_CONFIG_DIR=.*claude auth login$/);
});

test("the plugin's runtime files import nothing from the Phi app", () => {
	const dirP = join(root, "plugins/account"), phiOnly = new Set(["hub.ts", "account-rows.ts", "host.ts", "phi-host.ts", "config.ts", "signin.ts", "claude-renew.ts", "codex-renew.ts", "accounts-cli.ts", "usage-cli.ts"]);
	for (const f of readdirSync(dirP).filter(f => f.endsWith(".ts") && !phiOnly.has(f)))
		assert.doesNotMatch(readFileSync(join(dirP, f), "utf8"), /from "(\.\.\/)+core\/|from "(\.\.\/)+state\/|from "\.\/(hub|host|phi-host|signin)\.ts"/, `${f} reaches into the Phi app`);
});
