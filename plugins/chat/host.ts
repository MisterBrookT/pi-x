// Phi-only: loaded by the Phi host (never by plain Pi), which hands it to the chat plugin on `phi:host:chat`.
// Everything here may import the Phi base (core/*): talk mode, the tmux server, the hub, phi.db.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { remoteDefaultPort, remoteHost, remoteTokenPath } from "../core/hub-paths.ts";
import { renderInjection } from "../core/inject.ts";
import { tmuxServer } from "../shared/tmux-server.ts";
import { loadTalk, onTalkChange, setTalk, talkQueueList, talkQueueRead, talkQueueText, talkText, TALK_QUEUE_MSG, TALK_QUEUE_STATUS, TALK_STATUS } from "../core/talk.ts";
import { readFileSync } from "node:fs";
import { startAsleep } from "./alert.ts";
import { livePiPid } from "./live-session-id.ts";
import type { ChatHost } from "./index.ts";

async function groups() {
	try {
		const token = readFileSync(remoteTokenPath, "utf8").trim();
		const res = await fetch(`http://${remoteHost}:${remoteDefaultPort}/api/groups`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(1500) });
		return res.ok ? ((await res.json()) as { groups?: { id: string; members: string[] }[] }).groups ?? [] : [];
	} catch { return []; }
}

export const host = (_pi: Pick<ExtensionAPI, "events">): ChatHost => ({
	talk: {
		load: (session, send) => loadTalk(session, send as never), set: () => setTalk(), onChange: onTalkChange, text: talkText, queueText: talkQueueText,
		queueList: talkQueueList, queueRead: talkQueueRead, STATUS: TALK_STATUS, QUEUE_STATUS: TALK_QUEUE_STATUS, QUEUE_MSG: TALK_QUEUE_MSG, renderQueue: (message, options, theme) => renderInjection(message, {
			...options, keyText: () => options.keyText?.("app.tools.expand") ?? "ctrl+o",
		}, theme),
	},
	wake: startAsleep,
	livePiPid: session => livePiPid(session, tmuxServer()),
	groups,
});
