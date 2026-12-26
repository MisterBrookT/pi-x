// Until 2026-12-26 the model line was in the text of a report (model-note.ts), so pi-subagents did not see that the report was delivered and
// saved it to be sent again. Sessions still hold such copies; they are hidden from it while it looks for reports to send at a start.
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

type Session = ExtensionContext["sessionManager"];
type Entry = ReturnType<Session["getBranch"]>[number];
interface Notice { content?: unknown; details?: unknown }

const PENDING = "subagent-notify-pending", MODEL_LINE = /^Model(?: of [^\n]*)?: /;
const runsOf = (m: Notice) => ((m.details as { runs?: { runId?: string }[] } | undefined)?.runs ?? []).map(r => r.runId ?? "").join();
/** The run ids and the text as pi-subagents wrote it: without the model lines under the first line. */
function keyOf(m: Notice): string {
	const [first, ...rest] = String(m.content).split("\n");
	while (rest[0] !== undefined && MODEL_LINE.test(rest[0])) rest.shift();
	return [runsOf(m), first, ...rest].join("\n");
}
const copyOf = (e: Entry) => e.type === "custom" && e.customType === PENDING ? (e.data as { message?: Notice } | undefined)?.message : undefined;

/** The entries without the saved copies of reports that the session already has. */
function withoutTold(entries: Entry[]): Entry[] {
	if (!entries.some(copyOf)) return entries;
	const told = new Set(entries.flatMap(e => e.type === "custom_message" && e.customType === "subagent-notify" ? [keyOf(e)] : []));
	return entries.filter(e => { const m = copyOf(e); return !m || !told.has(keyOf(m)); });
}
/** Runs `start` (pi-subagents' session_start) while the session answers without those copies. */
export async function hidingTold(session: Session, start: () => unknown): Promise<void> {
	const own = Object.getOwnPropertyDescriptor(session, "getBranch"), read = session.getBranch;
	session.getBranch = function (this: Session, ...a: Parameters<Session["getBranch"]>) { return withoutTold(read.apply(session, a)); };
	try { await start(); } finally { if (own) Object.defineProperty(session, "getBranch", own); else Reflect.deleteProperty(session, "getBranch"); }
}
