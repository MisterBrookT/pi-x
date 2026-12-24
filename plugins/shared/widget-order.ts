/**
 * The one fixed order for everything above the input (brook 11-08, 11-09), top to bottom:
 *   messages, status row (waiting, jobs; where Pi's Thinking/Working loader sits), todo list, 4u, subagent lines, input, footer.
 * brook 11-09 (screenshot): the idle wait row sat under the 4u strip; it belongs right under the chat, above todo. The
 * subagent lines always sit directly above the input.
 * Pi keeps widgets in insertion order and every setWidget re-inserts its key at the end, so the order would follow
 * whichever widget updated last. Setting one of these keys re-sets every shown key after it, restoring the fixed order.
 */
export const ORDER = ["phi-status", "phi-todo", "foryou-live", "subagent-async"];
type SetWidget = (key: string, content: unknown, options?: unknown) => void;

// Per ui (Pi gives every extension of a session the same one), on globalThis because each plugin may load its own copy.
const g = globalThis as { __pixWidgetOrder?: WeakMap<object, Map<string, unknown>> };
const shownByUi = (g.__pixWidgetOrder ??= new WeakMap());

export const isOrderedWidget = (key: string): boolean => ORDER.includes(key);

export function setOrderedWidget(ui: object, key: string, content: unknown): void {
	const set: SetWidget = (k, c) => (ui as { setWidget?: SetWidget }).setWidget?.(k, c);
	let shown = shownByUi.get(ui);
	if (!shown) shownByUi.set(ui, shown = new Map());
	set(key, content);
	if (content === undefined) { shown.delete(key); return; }
	shown.set(key, content);
	for (const after of ORDER.slice(ORDER.indexOf(key) + 1)) if (shown.has(after)) set(after, shown.get(after));
}
