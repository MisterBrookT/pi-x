// @area models @speed commit
// tools 2026-12-26: "`pi --model <id>` is refused in 1 of 16 starts: find the cause". Pi drops the result of a login check that a
// later one overtook (earendil-works/pi#8810). Rule: whoever waited for a check sees the login, whatever the order. Real ModelRuntime.
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
const { waitForNewestCheck } = await import("../../plugins/account/start-login-race.ts");

/** The awaited check, overtaken by a slower one: does its caller know the login? */
async function overtaken() {
	const dir = mkdtempSync(join(tmpdir(), "login-checks-")), gates = [];
	const rt = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: join(dir, "models.json"), allowModelNetwork: false });
	let asked = 0; // a login check asks twice: for the models and for the login. The first check is quick, the later one slow.
	const check = async () => { if (++asked > 2) await new Promise(r => gates.push(r)); return { type: "api_key", source: "test" }; };
	const provider = { id: "made-up", name: "x", baseUrl: "http://127.0.0.1:9", auth: { apiKey: { name: "x", check, resolve: async () => ({ auth: { apiKey: "k" }, source: "test" }) } }, getModels: () => [], stream() {}, streamSimple() {} };
	rt.nativeExtensionProviders.set(provider.id, provider); rt.recomposeProvider(provider.id); // registerNativeProvider without its own refresh
	const awaited = rt.queueAvailabilityRefresh(); const late = rt.queueAvailabilityRefresh();
	const known = awaited.then(() => rt.hasConfiguredAuth(provider.id));
	await new Promise(r => setTimeout(r, 50)); gates.forEach(open => open()); await late;
	return known;
}

test("a login check that was overtaken ends when the newest has, so the login is known", async () => {
	assert.equal(await overtaken(), false, "Pi alone: when this fails, Pi has the fix and start-login-race.ts can go");
	waitForNewestCheck(); waitForNewestCheck();
	assert.equal(await overtaken(), true);
});

test("a failed newest check does not hang the others; another shape of Pi is left alone", async () => {
	let n = 0; const proto = { queueAvailabilityRefresh: async () => { if (++n === 2) throw new Error("no"); } };
	waitForNewestCheck(proto); const both = await Promise.allSettled([proto.queueAvailabilityRefresh(), proto.queueAvailabilityRefresh()]);
	assert.deepEqual(both.map(r => r.status), ["rejected", "rejected"], "Pi's refresh() catches it");
	const other = {}; waitForNewestCheck(other); assert.deepEqual(Object.keys(other), []);
});
