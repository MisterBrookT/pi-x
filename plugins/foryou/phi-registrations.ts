// Phi-only: 4u's row above the input, right after the todo list (core/widget-order.ts), and its message kind
// (core/message-kinds.ts). Imported by host.ts and hub.ts. brook 12-10 (repo split, PR 2).
import { registerWidgetSlot } from "../core/widget-order.ts";
import "./message-kind.ts";

registerWidgetSlot({ key: "foryou-live", kind: "foryou" }, "phi-todo");
