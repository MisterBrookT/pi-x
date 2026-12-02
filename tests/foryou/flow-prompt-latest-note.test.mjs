// @area 4u @speed commit
// brook 11-09: "this part, you cut by yourself": the 4u prompt carries only the latest note per loop.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as __m10 from "../../plugins/foryou/proactive-store.ts";
const { loopsList } = __m10;
