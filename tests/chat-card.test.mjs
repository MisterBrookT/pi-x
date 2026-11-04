// brook 11-04: a message from another session was a one-line cut-off label. It is a card like a tool call:
// collapsed = sender + first line, expanded = the full text. Same on the Mac (Pi's box) and the phone (details.tool).
import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { visibleWidth } from "@earendil-works/pi-tui";
const j = createJiti(import.meta.url);
const { default: registerChat, format } = await j.import("../plugins/chat/index.ts");
const { remoteMessages } = await j.import("../plugins/remote/remote-state.ts");
const theme = { fg: (_c, s) => s, bg: (_c, s) => `[bg]${s}`, bold: s => s };
const note = { thread: "55a46519", from: "for-you", to: "pix-ui", kind: "chat", hop: 0, at: 0, text: "brook OK'd: retire Kestrel dev on 3300.\nThen point the pin at 3301 and tell news-infra.\nThird line." };

test("Mac: a session message renders as a tool-like box, sender + first line collapsed, full text expanded", () => {
	const renderers = new Map();
	registerChat({ events: { on() {}, emit() {} }, on() {}, registerTool() {}, registerMessageRenderer: (k, f) => renderers.set(k, f), sendMessage() {}, getSessionName: () => "pix-ui" });
	const r = renderers.get("pix-chat");
	const msg = { details: note, content: format(note) };
	const shut = r(msg, { expanded: false }, theme).render(80).join("\n");
	assert.match(shut, /\[bg\]/, "a box with Pi's tool background");
	assert.match(shut, /for-you/);
	assert.match(shut, /brook OK'd: retire Kestrel dev on 3300\./, "the whole first line");
	assert.doesNotMatch(shut, /Then point the pin/, "collapsed shows only the first line");
	assert.match(shut, /more/, "says there is more");
	const open = r(msg, { expanded: true }, theme).render(80).join("\n");
	assert.match(open, /Then point the pin at 3301[\s\S]*Third line/);
	for (const w of [20, 40, 120]) for (const l of r(msg, { expanded: true }, theme).render(w)) assert.ok(visibleWidth(l.replaceAll("[bg]", "")) <= w, `fits ${w}`);
});

test("phone: the same message is a collapsed card (details.tool): sender + first line, full text inside", () => {
	const out = remoteMessages([{ role: "custom", customType: "pix-chat", display: true, details: note, content: format(note), timestamp: 1 }]);
	assert.equal(out.length, 1);
	const h = out[0].html;
	assert.match(h, /^<details class="tool peer" data-tool="peer-[^"]+"><summary><b>for-you<\/b><span class="label">brook OK&#39;d: retire Kestrel dev on 3300\.<\/span>/);
	assert.doesNotMatch(h, /<details[^>]* open/, "collapsed by default");
	assert.match(h, /Then point the pin at 3301/, "the full text is inside");
});
