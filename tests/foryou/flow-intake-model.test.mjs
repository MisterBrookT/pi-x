// @area 4u @speed commit
// 2026-12-16: "only brook puts items on his 4u list"; outside senders may not add notices.
import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { intake, IntakeError } from "../../plugins/foryou/intake.ts";
import { openItems } from "../../plugins/foryou/db.ts";

test("outside add is refused regardless of the supplied source, key, text or refs", () => {
	const dir = mkdtempSync(join(tmpdir(), "4u-intake-"));
	fc.assert(fc.property(fc.string(), fc.string(), fc.string(), fc.array(fc.string()), (source, key, text, refs) => {
		assert.throws(() => intake({ op: "add", source, key, text, refs }, dir), e => e instanceof IntakeError && /4u add refused/.test(e.message));
	}));
	assert.deepEqual(openItems(dir), []);
});
