// brook 12-10 (repo split, PR 2): 4u's automatic inputs ("[4u: new messages ...]" batches, held batches, urgent pings,
// reviews, taps) as a message kind (core/message-kinds.ts): remote delivers them as injections, the phone draws them
// as 4u cards, and a new-message batch waits in the talk queue. Imported by the foryou plugin and its hub.ts.
import { registerMessageKind } from "../shared/message-kinds.ts";

/** 4u inputs Phi writes itself, delivered by remote. */
export const FORYOU_INPUT = "phi-foryou-input";

const sources = (text: string) => [...new Set([...text.matchAll(/^### (.+?)(?: \(|$)/gm)].map(m => m[1]))];
const list = (src: string[]) => src.length ? `, ${src.slice(0, 3).join(", ")}${src.length > 3 ? ` +${src.length - 3}` : ""}` : "";
/** The quiet line for a batch, held batch or urgent ping; other 4u inputs (taps, reviews) show as they are. */
function forYouSummary(text: string): string | undefined {
	const fy = text.match(/^\[4u: (new messages|held|urgent)[^\]]*\]/);
	if (!fy) return undefined;
	if (fy[1] === "urgent") return `Urgent, ${text.replace(/^\[4u: urgent, ([^\]]*)\].*$/s, "$1")}`;
	if (fy[1] === "held") {
		const n = (text.match(/^\[4u: new messages/gm) ?? []).length;
		return `Held while you talked, ${n} batch${n === 1 ? "" : "es"}${list(sources(text))}`;
	}
	const n = (text.match(/^\s*▸/gm) ?? []).length;
	return `New messages${list(sources(text))}${n ? `, ${n} marked` : ""}`;
}

registerMessageKind({ id: "foryou", label: "4u", match: /^\[4u:/, customType: FORYOU_INPUT, summary: forYouSummary, holdInTalk: /^\[4u: new messages/ });
