// @area tools @speed commit
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { hostParts } from "../../plugins/core/installed.ts";
import { hostEvents } from "../helpers/host-events.mjs";

test("Phi can synchronously load and answer every installed adapter", () => {
	const parts = hostParts([fileURLToPath(new URL("../..", import.meta.url))]);
	assert.ok(parts.length);
	const events = hostEvents();
	for (const { name } of parts) {
		const bag = {};
		events.emit(`phi:host:${name}`, bag);
		assert.ok(Object.keys(bag).length, name);
	}
});
