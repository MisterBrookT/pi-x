// @area ui-phone @speed pr
// @passes-on-base only the /rc call and option names changed for phi-rc transports (tests/remote/transports/index.test.mjs carries the rule)
// brook 11-15: "add learn session ... Use the book icon." brook 11-23 (sidebar v2): "4u and learn should not be special
// ad-hoc rows." "4u and learn are not special. Each is just a Pi session running a different agent." The phone has no learn
// entry; a running learn session is an ordinary row (flow-sidebar-v2.test.mjs). The hub keeps POST /api/learn: one idle start in ~.
import test from "node:test";
import assert from "node:assert/strict";
import { startRemoteHub } from "../../../plugins/remote/hub/remote-hub.ts";


test("one learn session: repeated taps while it starts launch once; its board/tab name is learn", async t => {
	const launches = [], token = "m".repeat(32), hub = await startRemoteHub({ token, port: 0, home: "/Users/x", launch: async (...a) => { launches.push(a); } });
	t.after(() => hub.close());
	const tap = () => fetch(`http://127.0.0.1:${hub.port}/api/learn`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: "{}" }).then(r => r.status);
	assert.deepEqual(await Promise.all([tap(), tap(), tap(), tap(), tap()]).then(s => s.sort()), [200, 200, 200, 200, 202]);
	assert.equal(launches.length, 1, "five fast taps (brook 11-15: five tabs) start one session");
	const { nameBase } = await import("../../../plugins/chat/chat.ts");
	assert.equal(nameBase("/Users/x", "phi-learn"), "learn", "not the folder name (me-2..5)");
});
