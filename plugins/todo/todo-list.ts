import { truncateToWidth } from "@earendil-works/pi-tui";
import { capWidth, todoNowLine, wordCut } from "../shared/strip-render.ts";
import { registerStripPreview, stripValue, stripWidth } from "../shared/strip-registry.ts";

/** One widget row, as the screen part carries it: 1-based id, status, unfinished-or-not prerequisites. */
export interface ListTodo { id: string; text: string; status: "pending" | "active" | "done"; dependsOn?: string[]; after?: string }
type Tone = "edge" | "pending" | "active" | "done";
type Paint = (tone: Tone, text: string) => string;

/** At most this many task rows; the rest is one "+N more, /todo" line. */
const TODO_ROWS = 8;

/**
 * The plan widget as a plain list (brook 11-08): "1 text", no "#", no rails or circles.
 * One mark only: "> " on a step in progress, "✓ " on a done one, nothing on pending. Rows keep plan order.
 */
export function renderTodoList(items: readonly ListTodo[], width: number, paint: Paint = (_t, s) => s): string[] {
  if (width <= 0 || !items.some(i => i.status !== "done")) return [];
  // Keep the open work in view: drop the oldest done rows first.
  let shown = [...items];
  while (shown.length > TODO_ROWS && shown.some(i => i.status === "done")) { const k = shown.findIndex(i => i.status === "done"); shown = shown.filter((_, n) => n !== k); }
  const more = Math.max(0, shown.length - TODO_ROWS);
  shown = shown.slice(0, TODO_ROWS);
  const lines = shown.map(i => {
    // brook 11-10: unfinished prerequisites inline, "(after 1, 2)"; no "(after …)" means it can start now.
    const mark = i.status === "active" ? "> " : i.status === "done" ? "✓ " : "";
    return truncateToWidth(paint(i.status, `${mark}${i.id} ${i.text.replace(/\p{Cc}/gu, " ")}${i.after ?? ""}`), width, "");
  });
  if (more) lines.push(truncateToWidth(paint("edge", `+${more} more, /todo`), width, ""));
  return lines;
}

/** The todo widget as /strip sets it (brook 2026-11-22): "now" = one line `todo 3/9 now: <item>`; "3" = a rule and the
 * first 3 open rows; "all" = a rule and the whole list. Cuts end at a word, no glyph. */
export function todoStripLines(part: { done: number; total: number; now: string; items: readonly ListTodo[] }, mode: string, width: number, paint: Paint = (_t, s) => s, ruleWidth = width): string[] {
  if (mode === "off" || width <= 0) return [];
  if (mode === "now") return [paint("active", todoNowLine(part, width))];
  const items = mode === "3" ? part.items.filter(i => i.status !== "done").slice(0, 3) : part.items;
  const rows = renderTodoList(items, 10_000, (_t, s) => s).map((l, k) => {
    const i = items[k]; const tone: Tone = !i ? "edge" : i.status;
    return paint(tone, wordCut(l, width));
  });
  return [paint("edge", "─".repeat(Math.max(1, ruleWidth))), ...rows];
}

// The /strip preview draws the todo piece with this code and sample data (brook 2026-11-22: "use the real renderers").
const SAMPLE = { done: 3, total: 9, now: "Wire the strip registry into every plugin", items: [
  { id: "3", text: "Write the registry", status: "done" as const },
  { id: "4", text: "Wire the strip registry into every plugin", status: "active" as const },
  { id: "5", text: "Live preview on the strip page", status: "pending" as const },
  { id: "6", text: "Tests and docs", status: "pending" as const },
  { id: "7", text: "Commit and push", status: "pending" as const },
] };
registerStripPreview("todo", (width) => todoStripLines(SAMPLE, stripValue("todo"), capWidth(width, stripWidth("todo")), (_t, s) => s, width));
