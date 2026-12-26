// @area core @speed pr
// @passes-on-base only moved: the body is in helpers/nothing-lost.mjs now; it still fails with a8a9c3f or #130 taken out
import test from "node:test";
import { nothingLost } from "../helpers/nothing-lost.mjs";

test("any order of turns, messages, jobs, Esc, reload and restart: each message and each assigned session is there once", { timeout: 600_000 }, t => nothingLost(t, { runs: 40 }));
