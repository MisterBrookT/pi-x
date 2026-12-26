// A real Pi session in its own process, for tests that kill it (tests/job/flow-crash-props.test.mjs). Lines in: a command to
// start as a job (or its arguments as JSON), "wait", or how this Pi ends: "quit", "restart" (`session restart`), "update" (in place, same pid).
import "../account/phi-host.mjs";
import { createInterface } from "node:readline";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { piSession, say } from "./pi-session.mjs";
import chat from "../../plugins/chat/index.ts";
import job from "../../plugins/job/index.ts";
import { noteRestart } from "../../plugins/job/disk.ts";
const [file, dir] = process.argv.slice(2), resume = file !== "-";
const sm = resume ? SessionManager.open(file, dir) : SessionManager.create(dir, dir);
const h = await piSession({ after() {}, signal: new AbortController().signal }, () => say("ok"), { sessionManager: sm, resume, mode: "tui", extensions: [chat, job], tools: null });
if (!resume) await h.session.prompt("start");
const tool = args => h.session.extensionRunner.getToolDefinition("job").execute("c", args, undefined, undefined, h.session.extensionRunner.createContext());
console.log(`ready ${sm.getSessionFile()}`);
createInterface({ input: process.stdin }).on("line", async l => {
	if (["quit", "restart", "update"].includes(l)) {
		if (l === "restart") noteRestart(sm.getSessionId(), process.pid);
		if (l === "update") process.env.PHI_RESTARTING = "1";
		await h.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
		if (l !== "update") process.exit(0);
		const env = { ...process.env }; delete env.PHI_RESTARTING;
		process.execve(process.execPath, [process.execPath, ...process.execArgv, process.argv[1], sm.getSessionFile(), dir], env);
	}
	if (l !== "wait") { await tool({ action: "start", ...(l.startsWith("{") ? JSON.parse(l) : { command: l }) }); console.log("started"); return; }
	while (/: running/.test((await tool({ action: "output" })).content[0].text) || h.session.isStreaming) await new Promise(r => setTimeout(r, 20));
	await new Promise(r => setTimeout(r, 100)); console.log("quiet");
});
