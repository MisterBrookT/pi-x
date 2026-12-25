// pi-x's own copy of the parts it uses from phi's plugins/core/widget-order.ts (2026-12-25): the same shared list, so phi places our row.
/** A widget slot: its Pi widget key and the screen-state row kind it is (core/screen-state.ts). */
interface WidgetSlot { key: string; kind: string }
const BASE: WidgetSlot[] = [{ key: "phi-status", kind: "status" }, { key: "phi-todo", kind: "todo" }, { key: "subagent-async", kind: "subagents" }];
// On globalThis: each plugin may load its own copy of this module, and they share one order.
const slots = (): WidgetSlot[] => ((globalThis as { __phiWidgetSlots?: WidgetSlot[] }).__phiWidgetSlots ??= BASE.map(s => ({ ...s })));
/** A plugin's own row, placed right after `after` (a key); registering again is a no-op. */
export function registerWidgetSlot(slot: WidgetSlot, after: string): void {
	const s = slots();
	if (s.some(x => x.key === slot.key)) return;
	const i = s.findIndex(x => x.key === after);
	s.splice(i < 0 ? s.length - 1 : i + 1, 0, slot);
}
