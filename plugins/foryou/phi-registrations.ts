// Phi-only: 4u's row above the input, right after the todo list (shared/widget-slot.ts), and its message kind
// (shared/message-kinds.ts). Imported by host.ts and hub.ts. brook 12-10 (repo split, PR 2).
import { registerWidgetSlot } from "../shared/widget-slot.ts";
import "./message-kind.ts";

registerWidgetSlot({ key: "foryou-live", kind: "foryou" }, "phi-todo");
