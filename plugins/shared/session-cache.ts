// brook 11-09 (typing was slow in a 34K-entry session): getEntries() copies the whole session, getBranch() walks it and
// getContextUsage() projects the whole branch. Every keystroke repaints the footer and widgets, so render paths and
// timers read the session through here: reads refresh when the leaf, the model or
// the window usage is measured against moves.
// tests/footer/flow-typing-perf.test.mjs fails any other call site that is not on its allow-list.
import { PROVIDERS, currentProvider } from "./provider-ids.ts";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

type Session = Pick<ExtensionContext, "sessionManager"> & Partial<Pick<ExtensionContext, "model" | "modelRegistry" | "getContextUsage">>;
type Branch = ReturnType<ExtensionContext["sessionManager"]["getBranch"]>;
type Memo = { answered?: { leaf: unknown; provider?: string; model?: string }; branch?: { leaf: unknown; value: Branch }; context?: { leaf: unknown; model: string; value: ReturnType<ExtensionContext["getContextUsage"]> } };

const memos = new WeakMap<object, Memo>();
const memoOf = (ctx: Session): Memo => {
	let m = memos.get(ctx.sessionManager);
	if (!m) memos.set(ctx.sessionManager, (m = {}));
	return m;
};

/** The current branch; the same array until the leaf moves. */
function sessionBranch(ctx: Session): Branch {
	const m = memoOf(ctx), leaf = ctx.sessionManager.getLeafId();
	if (m.branch?.leaf !== leaf) m.branch = { leaf, value: ctx.sessionManager.getBranch() };
	return m.branch.value;
}

/** The window of the model that answered last, as the catalog says now. Pi measures an Auto session against it, and a
 * context cap can move it with no turn and no change to Auto itself. One branch walk per leaf, then a catalog lookup. */
function answeredWindow(ctx: Session): number | undefined {
	const m = memoOf(ctx), leaf = ctx.sessionManager.getLeafId();
	if (m.answered?.leaf !== leaf) {
		const last = sessionBranch(ctx).flatMap(e => e.type === "message" && e.message.role === "assistant" ? [e.message] : []).findLast(m => m.stopReason !== "error" && m.stopReason !== "aborted");
		m.answered = { leaf, provider: last?.provider, model: last?.model };
	}
	const { provider, model } = m.answered;
	return provider && model ? ctx.modelRegistry?.find(provider, model)?.contextWindow : undefined;
}

/** Context usage keyed by leaf, model and (under Auto) the answering model's window. */
export function sessionContextUsage(ctx: Session): ReturnType<ExtensionContext["getContextUsage"]> {
	const m = memoOf(ctx), leaf = ctx.sessionManager.getLeafId();
	const model = `${ctx.model?.provider}/${ctx.model?.id}/${ctx.model?.contextWindow}/${currentProvider(ctx.model?.provider ?? "") === PROVIDERS.auto.current ? answeredWindow(ctx) : ""}`;
	if (!m.context || m.context.leaf !== leaf || m.context.model !== model) {
		m.context = { leaf, model, value: ctx.getContextUsage?.() };
	}
	return m.context.value;
}
