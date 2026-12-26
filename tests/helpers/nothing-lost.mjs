// tools 2026-12-27: "one property test per class, over all plugins that keep state: random order of turn, reload, restart, Esc;
// afterwards nothing is lost and nothing happened twice." Real Pi sessions with chat, job and session together; only the model's replies are scripted.
// Not covered: subagents. tests/subagents/flow-survives-reload.test.mjs (needs phi) and wake-after-restart.test.mjs cover their results over a reload and a restart.
import "../account/phi-host.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkAsync, fc } from "./props.mjs";
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "lost-home-"));
for (const k of ["PI_SUBAGENT_CHILD", "PI_SUBAGENT_PARENT_SESSION", "PHI_CHAT_OFF"]) delete process.env[k];
const { SessionManager } = await import("@earendil-works/pi-coding-agent");
const { piSession, say } = await import("./pi-session.mjs");
const { default: chat } = await import("../../plugins/chat/index.ts");
const { send } = await import("../../plugins/chat/chat.ts");
const { default: job } = await import("../../plugins/job/index.ts");
const { default: session } = await import("../../plugins/session/index.ts");
const pause = ms => new Promise(r => setTimeout(r, ms));
async function until(what, ok) { for (let i = 0; i < 400; i++) { if (ok()) return; await pause(10); } throw new Error(`timed out: ${what}`); }

/** One session through its whole life. A turn runs until `finish` or `cut`. */
async function world(t, extensionPath) {
	const root = process.env.PHI_CHAT_DIR = mkdtempSync(join(tmpdir(), "lost-chat-")), dir = mkdtempSync(join(tmpdir(), "lost-session-"));
	const w = { sent: [], assigned: [], n: 0 };
	let release = [], hold = false;
	const script = () => hold ? new Promise(r => release.push(() => r(say("ok")))) : say("ok");
	const tracking = pi => session(pi, { board: () => w.assigned.concat("me").map(name => ({ name, session: name === "me" ? w.sm.getSessionId() : name })), send: () => {} });
	const open = resume => piSession(t, script, { sessionManager: w.sm, resume, mode: "tui", extensions: [chat, job, tracking], tools: null, extensionPath });
	w.sm = SessionManager.create(dir, dir);
	w.h = await open(false);
	await w.h.session.prompt("start"); // Pi writes the session file with the first answer
	const tool = (name, args) => w.h.session.extensionRunner.getToolDefinition(name).execute(`c${++w.n}`, args, undefined, undefined, w.h.session.extensionRunner.createContext());
	const idle = () => until("idle", () => !w.h.session.isStreaming);
	w.turn = async () => { if (w.h.session.isStreaming) return; hold = true; w.h.session.prompt("work").catch(() => {}); await until("turn", () => release.length > 0); };
	w.finish = async () => { hold = false; for (const r of release.splice(0)) r(); await idle(); };
	w.chat = async () => { const id = `note-${++w.n}`; send("tools", w.sm.getSessionName(), id, root); w.sent.push(id); };
	w.chatRead = async () => { await w.chat(); await pause(30); }; // usually read before the next step; `chat` is often still unread
	const running = async () => (await tool("job", { action: "output" })).content[0].text.match(/^Job \d+: running/gm)?.length ?? 0;
	w.job = async () => { if (await running() >= 4) await jobsEnded(); /* at most 4 at once */ const id = `job-${++w.n}`; await tool("job", { action: "start", command: `echo ${id}` }); w.sent.push(id); };
	w.assign = async () => { const name = `helper${++w.n}`; w.assigned.push(name); await tool("session", { action: "assign", name, task: "x" }); };
	// What Pi's terminal does on Esc and before a reload: empty the queue, then stop the turn.
	w.esc = async () => { hold = false; release = []; w.h.session.clearQueue(); await w.h.session.abort(); };
	w.reload = async () => { await w.esc(); await w.h.session.reload(); };
	w.restart = async () => {
		await jobsEnded(); await w.esc();
		await w.h.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" }); w.h.session.dispose();
		w.sm = SessionManager.open(w.sm.getSessionFile(), dir);
		w.h = await open(true);
	};
	const jobsEnded = async () => { for (let i = 0; i < 400; i++) { const r = await tool("job", { action: "output" }); if (!/: running/.test(r.content[0].text)) return; await pause(10); } throw new Error("a job never ended"); };
	w.arrived = () => w.sm.getEntries().filter(e => e.type === "custom_message").map(e => /(note|job)-\d+/.exec(e.customType === "phi-chat" ? e.details.text : e.customType === "phi-background" ? e.details.command : "")?.[0]).filter(Boolean);
	w.tracked = async () => (await tool("session", { action: "list" })).content[0].text.split("\n").filter(l => /: live$/.test(l)).map(l => l.split(" ")[0]);
	const unread = () => readdirSync(root, { recursive: true }).filter(f => /inbox\/.*\.json$/.test(String(f))).length;
	// A missed file event is made up for by chat's 5 s poll: late is not lost.
	w.end = async () => { await jobsEnded(); await w.finish(); for (let i = 0; i < 800 && unread(); i++) await pause(10); await pause(60); await idle(); };
	return w;
}

const step = fc.constantFrom("turn", "turn", "finish", "chat", "chatRead", "job", "job", "assign", "esc", "reload", "restart");
/** Each message and each assigned session is there once. `extensionPath`: more extensions in the same session. -> how many extensions ran. */
export async function nothingLost(t, { runs, extensionPath }) {
	let loaded = 0;
	await checkAsync(fc.asyncProperty(fc.array(step, { minLength: 3, maxLength: 12 }), async steps => {
		const w = await world(t, extensionPath);
		for (const s of steps) await w[s]();
		await w.end();
		loaded = Math.max(loaded, w.h.session.extensionRunner.getExtensionPaths().length);
		assert.deepEqual(w.arrived().sort(), [...w.sent].sort(), "messages");
		assert.deepEqual((await w.tracked()).sort(), [...w.assigned].sort(), "assigned sessions");
		assert.deepEqual(w.h.extensionErrors, []);
	}), Number(process.env.PHI_FC_RUNS ?? runs));
	return loaded;
}
