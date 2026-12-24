// brook 11-09 (Otty sidebar "Continue" list): "sidebar cannot show they are working". Phi tells Otty its live state
// over OSC 7501 (program status), in the words its session lists use (tests/core/flow-one-live-state.test.mjs compares them).
// Phi is the only sender: Pi's own reporter (session name only, no waits or workers) is muted by wrapping the terminal.
import type { ProgramStatus } from "@earendil-works/pi-tui";

/** What the tab status reads. */
export interface TabState { busy?: boolean; question?: unknown; wait?: string; workers?: number; jobs?: number }
const count = (n: number, what: string) => `${n} ${what}${n > 1 ? "s" : ""} running`;

/** blocked while a question waits for brook; working, with what is going on, while a wait, a turn, workers or jobs run; idle otherwise. */
function programStatusFor(s: TabState): ProgramStatus {
	if (s.question) return { state: "blocked", kind: "question", app: "pi" };
	const message = s.wait || (s.busy ? "Thinking..." : s.workers ? count(s.workers, "worker") : s.jobs ? count(s.jobs, "job") : "");
	return message ? { state: "working", message, app: "pi" } : { state: "idle", app: "pi" };
}

type Terminal = { setProgramStatus(status: ProgramStatus): void };
const OWN = Symbol.for("phi.programStatus");

/** Take over the terminal's program status: Pi's own calls are dropped, report() sends only on change. */
export function ownProgramStatus(terminal: Terminal): { report(s: TabState): void } {
	const t = terminal as Terminal & { [OWN]?: { report(s: TabState): void } };
	if (t[OWN]) return t[OWN];
	const send = terminal.setProgramStatus.bind(terminal);
	let last = "", error = "";
	const put = (st: ProgramStatus) => { const key = JSON.stringify(st); if (key === last) return; last = key; send(st); };
	/* brook 11-09: Pi's error passes through (first line, shown red); it stays until the next turn. Pi's done and the rest are dropped. */
	terminal.setProgramStatus = (st: ProgramStatus) => {
		if (st?.state !== "error") return;
		error = String(st.message || "error").split("\n")[0].trim() || "error";
		put({ state: "error", message: error, app: "pi" });
	};
	const own = { report(s: TabState) {
		const st = programStatusFor(s);
		if (st.state === "idle" && error) return;
		if (st.state !== "idle") error = "";
		put(st);
	} };
	t[OWN] = own;
	return own;
}
