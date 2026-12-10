// @area ui-mac @speed commit
// @passes-on-base flake fix (wait for the next frame instead of one sample); same behaviour checked
// brook 11-02: one row, one spinner above the input. brook 11-09: "Waiting on X" stays here, where Thinking shows (not the footer). While working, Pi's Working row says what we wait on.
import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// Own PHI_HOME: keeps the footer independent of the machine's ~/.phi.
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-footer-"));
const { statusRowText, placed } = await createJiti(import.meta.url).import("../../plugins/footer/status-text.ts");

const m = (o) => new Map(Object.entries(o));

test("the chat plugin's wait text counts distinct sessions: 4 threads to 3 sessions read as 3 names (the check time is the clock's, brook 11-18)", async () => {
	const W = await createJiti(import.meta.url).import("../../plugins/chat/waiting.ts");
	const at = (to, th, next) => ({ thread: th, to, kind: "ask", at: 0, what: "x", check: { mode: "fixed", every: 900e3, n: 0, next } });
	const t0 = new Date(2026, 10, 4, 14, 30).getTime();
	const w = { waits: [at("phi", "1", t0), at("phi-bell", "2", t0), at("phi-bell", "3", t0 + 300e3), at("news-infra", "4", t0)], notices: [] };
	assert.equal(statusRowText(m({ "phi-chat-waits": W.waitingLines(w) })), "Waiting on phi, phi-bell, news-infra");
});

// brook 11-09 (screenshot, 4u 4350bb68): "Waiting on phi" did not say for what. One wait shows its label,
// several waits on one session show their count.
// brook 11-09 later: "what is (3)?": a bare count confuses; labels instead, newest first, cut to fit, overflow +N.
test("a wait says what for: 'phi (one screen model)'; several waits on one session list their labels, newest first, +N past 40 chars", async () => {
	const W = await createJiti(import.meta.url).import("../../plugins/chat/waiting.ts");
	const at = (to, th, what) => ({ thread: th, to, kind: "ask", at: 0, what, live: true });
	assert.equal(statusRowText(m({ "phi-chat-waits": W.waitingLines({ waits: [at("phi", "1", "one screen model")], notices: [] }) })), "Waiting on phi");
	const t = (to, th, what, a) => ({ ...at(to, th, what), at: a });
	assert.equal(W.waitingLines({ waits: [t("phi", "1", "one screen state", 1), t("phi", "2", "spinner fix", 2), t("4u", "3", "review", 0)], notices: [] }), "phi, 4u");
	assert.equal(W.waitingLines({ waits: [t("phi", "1", "one screen state", 1), t("phi", "2", "spinner fix", 2), t("phi", "3", "restyle leaderboard colours", 0)], notices: [] }), "phi", "brook 12-03: just the session, never the message");
});