// @area 4u @speed commit
// brook 2026-12-14: "The 4u session is retired (no 4u session; each meta session leads its area) ... Make it stop starting
// a 4u session: route those prompts to the meta session of the item's area if it can tell, else to the session brook has
// open, else just keep the item on the 4u list."
// Rule (route.ts): an item's area is its line, source, adding session or intake sender; a live session with that name
// leads to its top meta session on the board (snapshot parents and brook's drag). No single meta session -> the session
// brook has open; none -> nothing (the hub answers 503 and the item stays). No code path launches a 4u session.
import "../helpers/hermetic.mjs";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { addItem } from "../../plugins/foryou/items.ts";
import { addLive } from "../helpers/fy-live.mjs";
import { forYouHub } from "../../plugins/foryou/hub.ts";
import { areaNames, routeTarget } from "../../plugins/foryou/route.ts";
import { startRemoteHub } from "../../plugins/remote/hub/remote-hub.ts";

const s = (id, name, x = {}) => ({ id, name, cwd: "/w", busy: false, ...x });
// The fake registry: the live sessions the hub knows (as on 12-14: ml leads mlinfra and kestrel; tools leads phi).
const live = [s("ml", "ml", { role: "meta" }), s("sched", "mlinfra", { parent: "ml" }), s("kestrel", "kestrel"), s("tools", "tools", { role: "meta" }), s("phi", "phi", { parent: "tools" }), s("travel", "travel")];

test("route: the item's area -> its meta session; else the open session; else nothing", () => {
	assert.deepEqual(routeTarget({ names: ["mlinfra"], live, parents: {} }), { id: "ml", name: "ml", by: "area" });
	assert.deepEqual(routeTarget({ names: ["kestrel"], live, parents: { kestrel: "ml" } }), { id: "ml", name: "ml", by: "area" }, "brook's drag counts");
	assert.deepEqual(routeTarget({ names: ["phi"], live, parents: {}, open: "travel" }), { id: "tools", name: "tools", by: "area" }, "the area wins over the open session");
	assert.deepEqual(routeTarget({ names: ["tools"], live, parents: {} }), { id: "tools", name: "tools", by: "area" }, "the meta session itself");
	assert.deepEqual(routeTarget({ names: ["wechat: rook"], live, parents: {}, open: "travel" }), { id: "travel", name: "travel", by: "open" }, "no area: the open session");
	assert.equal(routeTarget({ names: ["kestrel"], live, parents: {} }), undefined, "an area with no meta session and nothing open: kept");
	assert.equal(routeTarget({ names: [], live, parents: {}, open: "gone" }), undefined, "an open id that is not live: kept");
});

test("area names: line, source, adding session, intake sender", () => {
	const d = mkdtempSync(join(tmpdir(), "fy-route-")); mkdirSync(join(d, "memory"));
	const a = addItem({ text: "pool-ev stuck", source: "mlinfra", sourceKey: "intake:mlinfra:tracked-runs:pool-ev" }, d, undefined, { kind: "direct-prompt" });
	assert.deepEqual(areaNames(a.id, d), ["mlinfra", "mlinfra"]);
	const b = addItem({ text: "read later", source: "WeChat: Rook", by: "learn" }, d, undefined, { kind: "direct-prompt" });
	assert.deepEqual(areaNames(b.id, d), ["wechat: rook", "learn"]);
	assert.deepEqual(areaNames("nope", d), []);
});

test("hub: a batch goes to the area's meta session; nothing open and no area keeps the asks; nothing launches a 4u session", async t => {
	const d = mkdtempSync(join(tmpdir(), "fy-route-hub-")); mkdirSync(join(d, "memory"));
	const ask = addLive(d, { source: "mlinfra", sourceKey: "intake:mlinfra:x", why: "pool-ev stuck", who: "mlinfra" });
	const token = "r".repeat(32), hub = await startRemoteHub({ token, port: 0, home: d, plugins: [forYouHub({ dir: d, parents: () => ({}) })] });
	t.after(() => hub.close());
	const H = { authorization: `Bearer ${token}`, "content-type": "application/json" }, base = `http://127.0.0.1:${hub.port}`;
	const batch = body => fetch(`${base}/api/foryou/batch`, { method: "POST", headers: H, body: JSON.stringify({ items: [{ id: ask.id, kind: "live" }], ...body }) });
	assert.equal((await batch({})).status, 503, "no meta session, nothing open: kept");
	for (const x of live) await fetch(`${base}/agent/${x.id}`, { method: "PUT", headers: H, body: JSON.stringify({ ...x, messages: [] }) });
	const r = await batch({ session: "travel" });
	assert.equal(r.status, 200); assert.equal((await r.json()).to, "ml", "the area's meta session, not the open one");
	const got = (await (await fetch(`${base}/agent/ml/next?wait=0`, { headers: H })).json()).prompts;
	assert.match(JSON.stringify(got), /answered them together[\s\S]*pool-ev stuck/);
	const src = readdirSync(new URL("../../plugins/foryou/", import.meta.url)).filter(f => f.endsWith(".ts")).map(f => readFileSync(new URL(`../../plugins/foryou/${f}`, import.meta.url), "utf8")).join("\n");
	assert.doesNotMatch(src, /startForYou|launchPi|phi-foryou"/, "no code path starts a 4u session");
});
