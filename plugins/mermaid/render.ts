/**
 * Mermaid rendering for the terminal, on top of `lovely-mermaid`.
 *
 * Pi's built-in renderer bundles an older `grok-mermaid` whose parser
 * rejects valid Mermaid that GitHub renders fine. This module renders with
 * the current `lovely-mermaid` and applies one fix that is still upstream
 * (xl0/lovely-mermaid#7): an HTML entity's `;` must not end a statement.
 */

import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

// lovely-mermaid loads on the first diagram, not with every Pi that imports this module (tests/remote/flow-startup-imports.test.mjs).
let lovely: typeof import("lovely-mermaid") | undefined;
const lovelyMermaid = () => lovely ??= createRequire(import.meta.url)(fileURLToPath(import.meta.resolve("lovely-mermaid"))) as typeof import("lovely-mermaid");

/** Longest entity body kept intact, e.g. `&thinsp;`. */
const ENTITY_MAX = 10;

/**
 * Length of the HTML entity at `chars[i]` (`&` through `;`), or 0.
 * Recognises `&name;`, `&#123;` and `&#x1F;`; anything else is a literal `&`.
 */
function entityLength(chars: string[], i: number): number {
  if (chars[i] !== "&") return 0;
  let j = i + 1;
  const hi = Math.min(j + ENTITY_MAX, chars.length);
  if (chars[j] === "#") {
    j++;
    const hex = chars[j] === "x" || chars[j] === "X";
    if (hex) j++;
    const start = j;
    while (j < hi && (hex ? /[0-9a-fA-F]/ : /[0-9]/).test(chars[j] ?? "")) j++;
    if (j === start) return 0;
  } else {
    const start = j;
    while (j < hi && /[A-Za-z0-9]/.test(chars[j] ?? "")) j++;
    if (j === start) return 0;
  }
  return chars[j] === ";" ? j - i + 1 : 0;
}

const NAMED: Record<string, string> = {
  quot: '"', amp: "&", lt: "<", gt: ">", apos: "'", nbsp: "\u00A0",
  hellip: "\u2026", mdash: "\u2014", ndash: "\u2013", larr: "\u2190",
  rarr: "\u2192", uarr: "\u2191", darr: "\u2193", times: "\u00D7",
  copy: "\u00A9", deg: "\u00B0", middot: "\u00B7", bull: "\u2022",
};

function decodeEntity(body: string): string | null {
  if (body.startsWith("#")) {
    const hex = body[1] === "x" || body[1] === "X";
    const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : null;
  }
  return NAMED[body] ?? null;
}

/** Private-use code points stand in for entities while the parser runs. */
const PLACEHOLDER_BASE = 0xe000;

export interface Preprocessed {
  src: string;
  /** Placeholder character to the decoded text it stands for. */
  swaps: Map<string, string>;
}

/**
 * Replace each HTML entity outside a double-quoted span with a single
 * private-use character, so the `;` that terminates it never reaches the
 * statement splitter. Quoted spans are left alone: the parser treats them as
 * opaque and decodes entities inside them itself. The renderer's output is
 * mapped back with `restore`.
 *
 * Substituting rather than decoding keeps Mermaid's meaning: `&quot;` is a
 * literal quote character, not the start of a quoted label.
 *
 * Exported for tests.
 */
export function preprocessEntities(src: string): Preprocessed {
  const chars = [...src];
  const swaps = new Map<string, string>();
  const byText = new Map<string, string>();
  let out = "";
  let inQuotes = false;
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i] as string;
    if (c === '"') {
      inQuotes = !inQuotes;
      out += c;
      continue;
    }
    if (inQuotes || c !== "&") {
      out += c;
      continue;
    }
    const len = entityLength(chars, i);
    const decoded = len ? decodeEntity(chars.slice(i + 1, i + len - 1).join("")) : null;
    if (decoded === null) {
      out += c;
      continue;
    }
    let placeholder = byText.get(decoded);
    if (!placeholder) {
      placeholder = String.fromCodePoint(PLACEHOLDER_BASE + swaps.size);
      swaps.set(placeholder, decoded);
      byText.set(decoded, placeholder);
    }
    out += placeholder;
    i += len - 1;
  }
  return { src: out, swaps };
}

function restore(line: string, swaps: Map<string, string>): string {
  if (swaps.size === 0) return line;
  let result = line;
  for (const [placeholder, text] of swaps) result = result.replaceAll(placeholder, text);
  return result;
}

interface StyledSpan { cls: string; text: string; role?: string; classes?: string[]; href?: string }

/** `classDef` fills and colours, keyed by class name, as the author wrote them. */
type ClassDefs = Record<string, Record<string, string>>;

export interface MermaidArt {
  plain: string[];
  styled: StyledSpan[][];
  /** Needed to turn a span's class names into colour; dropping it loses styling. */
  classDefs?: ClassDefs;
  width: number;
  warnings: string[];
}

/**
 * A per-node `style ID fill:#rrggbb,...` statement. Mermaid accepts this as a
 * shorthand for a one-off `classDef`, and models reach for it constantly, but
 * `lovely-mermaid` only understands `classDef` plus `class`.
 */
const STYLE = /^([ \t]*)style[ \t]+([\w-]+)[ \t]+([^\n]+)$/gm;

/**
 * Rewrite `style X fill:...` into the `classDef`/`class` pair that the
 * renderer understands, so a diagram coloured the common way is not drawn as
 * undifferentiated boxes. Each node gets its own generated class, which keeps
 * per-node styles distinct even when two nodes share no properties.
 */
export function stylesToClassDefs(src: string): string {
  const defs: string[] = [];
  const body = src.replace(STYLE, (_raw, indent: string, id: string, props: string) => {
    const name = `phistyle${defs.length}`;
    defs.push(`${indent}classDef ${name} ${props.trim()}`, `${indent}class ${id} ${name}`);
    return "";
  });
  if (defs.length === 0) return src;
  return `${body.replace(/\n{3,}/g, "\n\n").trimEnd()}\n${defs.join("\n")}`;
}

/**
 * Header of a flowchart/graph declaration, capturing its direction keyword.
 * Also matches a nested `direction LR` inside subgraphs.
 */
const DIRECTION = /^([ \t]*)(flowchart|graph|direction)([ \t]+)(LR|RL|TB|TD|BT)\b/gm;

/** Rewrite every horizontal direction in `src` to top-down. */
function toVertical(src: string): string | null {
  let changed = false;
  const out = src.replace(DIRECTION, (raw, indent, kw, gap, dir) => {
    if (dir !== "LR" && dir !== "RL") return raw;
    changed = true;
    return `${indent}${kw}${gap}${dir === "LR" ? "TD" : "BT"}`;
  });
  return changed ? out : null;
}

/**
 * Render `src`, falling back to a top-down layout when the requested
 * horizontal one does not fit in `width`. Terminal art cannot be scaled down
 * like an image, so re-laying the diagram out is the only way to keep it
 * readable in a narrow pane. Returns the widest rendering that fits, or the
 * original when nothing does, so the caller can decide what to do.
 */
export function renderFitted(src: string, width: number): MermaidArt {
  const art = renderMermaid(src);
  if (art.warnings.length > 0 || art.width <= width) return art;
  if (!/^\s*(flowchart|graph)\b/m.test(src)) return compactSequence(src, width) ?? art;
  // Flowcharts: try ever more compact versions; keep the first one that fits.
  const vertical = toVertical(src) ?? src;
  const steps = [
    vertical,
    wrapLabels(vertical, 18),
    flattenSubgraphs(wrapLabels(vertical, 18)),
    wrapLabels(flattenSubgraphs(vertical), 12),
    dropEdgeLabels(wrapLabels(flattenSubgraphs(vertical), 12)),
  ];
  for (const step of steps) {
    if (step === src) continue;
    const alt = renderMermaid(step);
    if (alt.warnings.length === 0 && alt.plain.length > 0 && alt.width <= width) return alt;
  }
  // Nothing fits (e.g. many side-by-side groups): an outline beats raw source or a box wider than the screen.
  return outlineFlowchart(src, width) ?? art;
}

interface Group { title: string; ids: string[] }
interface Outline { label: Map<string, string>; groups: Group[]; loose: string[]; edges: [string, string][] }
const EDGE = /\s*(?:-->\|[^|]*\||--\s[^-]+?\s-->|-\.->|==>|-->|---)\s*/;
const cleanLabel = (t: string) => t.replace(/^"|"$/g, "").replace(/<br\s*\/?>/gi, " ").trim();

/** A flowchart's groups (subgraphs), its nodes outside any group, and its arrows. */
function parseOutline(src: string): Outline {
  const o: Outline = { label: new Map(), groups: [], loose: [], edges: [] };
  let ids = o.loose;
  for (const raw of src.split("\n").slice(1)) {
    const line = raw.trim();
    if (!line || line.startsWith("%%") || /^(classDef|class|style|linkStyle|direction)\b/.test(line)) continue;
    const sg = line.match(/^subgraph\s+([^\s\[]+)\s*(?:\[(.*)\])?\s*$/);
    if (sg) { const group = { title: cleanLabel(sg[2] ?? sg[1]), ids: [] }; o.groups.push(group); ids = group.ids; continue; }
    if (line === "end") { ids = o.loose; continue; }
    const nodes = [...line.matchAll(NODE_LABEL)];
    for (const n of nodes) o.label.set(n[1], cleanLabel(n[4]));
    const parts = line.replace(NODE_LABEL, "$1").split(EDGE).map(x => x.trim()).filter(Boolean);
    if (parts.length > 1) for (let i = 1; i < parts.length; i++) o.edges.push([parts[i - 1], parts[i]]);
    else ids.push(...(nodes.length ? nodes.map(n => n[1]) : parts));
  }
  return o;
}

/**
 * A flowchart as an indented text outline: each group (subgraph) with its items, then the arrows.
 * Last resort for diagrams no layout can fit; every line fits `width`.
 */
function outlineFlowchart(src: string, width: number): MermaidArt | null {
  const { label, groups, loose, edges } = parseOutline(src);
  if (!groups.length && !loose.length) return null;
  const name = (id: string) => label.get(id) ?? id;
  const short = (id: string) => name(id).split(":")[0];
  const out: string[] = [];
  const put = (lead: string, text: string) => wrapText(text, Math.max(8, width - lead.length)).forEach((l, i) => out.push((i ? " ".repeat(lead.length) : lead) + l));
  for (const g of groups) { put("", g.title); for (const id of g.ids) put("  - ", name(id)); }
  for (const id of loose) put("- ", name(id));
  if (edges.length) { out.push(""); for (const [a, b] of edges) put("", `${short(a)} → ${short(b)}`); }
  return { plain: out, styled: out.map(text => [{ cls: "", text }]), width: Math.max(...out.map(l => [...l].length)), warnings: [] };
}

/** Node shapes whose label can be wrapped: [..] (..) ([..]) [(..)] ((..)) {..} [[..]], quoted or not. */
const NODE_LABEL = /(\b[A-Za-z_][\w-]*)(\[\(|\(\[|\(\(|\[\[|\[|\(|\{)("?)([^\]\)\}"]+?)\3(\)\]|\]\)|\)\)|\]\]|\]|\)|\})/g;

/** Insert `<br/>` into long node labels so boxes get narrower. Existing breaks are kept. */
export function wrapLabels(src: string, width: number): string {
  return src.split("\n").map(line => {
    if (/^\s*(subgraph|classDef|class|style|linkStyle|%%)\b/.test(line)) return line;
    return line.replace(NODE_LABEL, (raw, id, open, q, text, close) => {
      const parts = String(text).split(/<br\s*\/?>/i).flatMap(part => wrapText(part, width));
      return parts.length > 1 ? `${id}${open}"${parts.join("<br/>")}"${close}` : raw;
    });
  }).join("\n");
}

/** Remove subgraph boxes (keep their nodes and edges). Boxes cost width a narrow pane cannot spare. */
export function flattenSubgraphs(src: string): string {
  return src.split("\n").filter(line => !/^\s*(subgraph\b.*|end\s*)$/.test(line)).join("\n");
}

/** Last resort: drop edge labels (`-->|x|`, `-- x -->`). */
export function dropEdgeLabels(src: string): string {
  return src.replace(/(-->|---|-.->|==>)\|[^|]*\|/g, "$1").replace(/--\s+[^-\n>][^\n]*?\s+-->/g, "-->");
}

/** How each sequence arrow is drawn. */
const SEQ_STYLE = new Map<string, { line: string; head: string }>([
  ["-->>", { line: "╌", head: "▶" }],
  ["->>", { line: "─", head: "▶" }],
  ["--x", { line: "╌", head: "×" }],
  ["-x", { line: "─", head: "×" }],
  ["--)", { line: "╌", head: ")" }],
  ["-)", { line: "─", head: ")" }],
  ["-->", { line: "╌", head: "" }],
  ["->", { line: "─", head: "" }],
]);
const LEFT_HEAD: Record<string, string> = { "▶": "◀", "×": "×", ")": "(", "": "" };

const SEQ_PARTICIPANT = /^participant[ \t]+(\w+)(?:[ \t]+as[ \t]+(.+))?$/;
const SEQ_MESSAGE = /^(\w+)[ \t]*(-->>|->>|--x|-x|--\)|-\)|-->|->)[ \t]*(\w+)[ \t]*:[ \t]*(.*)$/;

/** Narrowest column (box plus gap) a compact sequence participant may get. */
const COMPACT_MIN_COLUMN = 7;

function wrapText(text: string, width: number): string[] {
  const lines: string[] = [];
  let cur = "";
  for (let word of text.split(/\s+/).filter(Boolean)) {
    while ([...word].length > width) {
      if (cur) { lines.push(cur); cur = ""; }
      const chars = [...word];
      lines.push(chars.slice(0, width).join(""));
      word = chars.slice(width).join("");
    }
    if (!cur) cur = word;
    else if ([...cur].length + 1 + [...word].length <= width) cur += ` ${word}`;
    else { lines.push(cur); cur = word; }
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [""];
}

function decodeLabel(text: string): string {
  const { src, swaps } = preprocessEntities(text.replace(/<br\s*\/?>/gi, " "));
  return restore(src, swaps).replace(/^"(.*)"$/, "$1").trim();
}

interface SeqMessage { from: string; op: string; to: string; text: string }
interface Sequence { order: string[]; labels: Map<string, string>; messages: SeqMessage[] }

/** Participants and messages in order; null when a line is anything else. */
function parseSequence(src: string): Sequence | null {
  const lines = src.split("\n").map((l) => l.trim());
  const first = lines.findIndex((l) => l && !l.startsWith("%%"));
  if (first < 0 || lines[first] !== "sequenceDiagram") return null;
  const labels = new Map<string, string>(), messages: SeqMessage[] = [];
  const see = (id: string) => { if (!labels.has(id)) labels.set(id, id); };
  for (const line of lines.slice(first + 1)) {
    if (!line || line.startsWith("%%")) continue;
    const p = SEQ_PARTICIPANT.exec(line);
    if (p) { see(p[1]); if (p[2]) labels.set(p[1], decodeLabel(p[2])); continue; }
    const m = SEQ_MESSAGE.exec(line);
    if (!m) return null;
    see(m[1]); see(m[3]);
    messages.push({ from: m[1], op: m[2], to: m[3], text: decodeLabel(m[4]) });
  }
  return messages.length ? { order: [...labels.keys()], labels, messages } : null;
}

/** The empty grid of a compact sequence: equal columns with a lifeline in the middle of each. */
function seqGrid(count: number, col: number) {
  const center = Array.from({ length: count }, (_, i) => i * col + Math.floor(col / 2)), total = count * col;
  const blank = (): string[] => Array.from({ length: total }, () => " ");
  const lifelines = () => { const r = blank(); for (const c of center) r[c] = "│"; return r; };
  return { center, total, col, blank, lifelines };
}
type SeqGrid = ReturnType<typeof seqGrid>;
const putAt = (row: string[], at: number, text: string) => [...text].forEach((ch, k) => { row[at + k] = ch; });

/** The participant boxes, all as tall as the tallest label. */
function seqBoxes(labels: string[], g: SeqGrid): string[][] {
  const inner = g.col - 4, boxes = labels.map((l) => wrapText(l, inner)), height = Math.max(...boxes.map((b) => b.length));
  const top = g.blank(), bottom = g.blank();
  boxes.forEach((_, i) => {
    putAt(top, i * g.col + 1, `┌${"─".repeat(inner)}┐`);
    putAt(bottom, i * g.col + 1, `└${"─".repeat(inner)}┘`);
    bottom[g.center[i]] = "┬";
  });
  const middle = Array.from({ length: height }, (_, r) => {
    const row = g.blank();
    boxes.forEach((box, i) => {
      const text = box[r] ?? "", pad = inner - [...text].length;
      putAt(row, i * g.col + 1, `│${" ".repeat(Math.floor(pad / 2))}${text}${" ".repeat(pad - Math.floor(pad / 2))}│`);
    });
    return row;
  });
  return [top, ...middle, bottom];
}

/** A message to itself: a small loop to the right of the lifeline, text beside it; null when there is no room. */
function selfMessage(text: string, head: string, a: number, g: SeqGrid, width: number): string[][] | null {
  const room = Math.max(width, g.total) - a - 4;  // the loop text may run past the last column, up to the pane
  if (room < 6) return null;
  const rows = wrapText(text || " ", room).map((l, k) => {
    const row = g.lifelines();
    putAt(row, a, k === 0 ? "├─╮" : "│ │");
    putAt(row, a + 4, l);
    return row;
  });
  const last = g.lifelines();
  putAt(last, a + 1, `${LEFT_HEAD[head] || "─"}╯`);
  return [...rows, last];
}

/** A message between two lifelines: its text wrapped on rows of its own, then the arrow. */
function arrowMessage(text: string, style: { line: string; head: string }, a: number, b: number, g: SeqGrid): string[][] {
  const lo = Math.min(a, b), hi = Math.max(a, b);
  const rows = (text ? wrapText(text, hi - lo - 3) : []).map((l) => { const row = g.lifelines(); putAt(row, lo + 2, l); return row; });
  const row = g.lifelines();
  for (let c = lo + 1; c < hi; c++) row[c] = style.line;
  if (style.head) row[b > a ? hi - 1 : lo + 1] = b > a ? style.head : LEFT_HEAD[style.head];
  return [...rows, row];
}

/**
 * A too-wide sequence diagram redrawn in equal narrow columns: participant
 * boxes wrap their labels, lifelines run below them, and each message's text
 * is wrapped onto its own rows above a solid/dashed arrow between the two
 * lifelines. Only participant declarations and messages are understood;
 * anything else returns null so the caller keeps the original rendering.
 */
function compactSequence(src: string, width: number): MermaidArt | null {
  const seq = parseSequence(src);
  if (!seq) return null;
  const { order, labels, messages } = seq, col = Math.floor(width / order.length);
  if (col < COMPACT_MIN_COLUMN) return null;
  const g = seqGrid(order.length, col), rows = seqBoxes(order.map((id) => labels.get(id) ?? id), g);
  for (const msg of messages) {
    const style = SEQ_STYLE.get(msg.op) ?? { line: "─", head: "" };
    const a = g.center[order.indexOf(msg.from)], b = g.center[order.indexOf(msg.to)];
    const drawn = a === b ? selfMessage(msg.text, style.head, a, g, width) : arrowMessage(msg.text, style, a, b, g);
    if (!drawn) return null;
    rows.push(g.lifelines(), ...drawn);
  }
  rows.push(g.lifelines());
  const out = rows.map((r) => r.join("").trimEnd()), w = Math.max(...out.map((l) => [...l].length));
  if (w > width) return null;
  return { plain: out, styled: out.map((text) => [{ cls: "", role: "none", text }]), width: w, warnings: [] };
}

export function renderMermaid(src: string): MermaidArt {
  const { src: prepared, swaps } = preprocessEntities(stylesToClassDefs(src));
  const art = lovelyMermaid().render(prepared) as MermaidArt;
  return {
    plain: art.plain.map((line) => restore(line, swaps)),
    styled: art.styled.map((row) => row.map((span) => ({ ...span, text: restore(span.text, swaps) }))),
    classDefs: art.classDefs,
    width: art.width,
    warnings: art.warnings ?? [],
  };
}

/**
 * The diagram as ANSI-coloured lines, so `classDef` fills and font colours
 * survive into the terminal. `plain` carries no styling at all, so a diagram
 * whose meaning depends on colour ("green = done, yellow = open") reads as
 * undifferentiated boxes without this.
 */
export function colorize(art: MermaidArt): string[] {
  // An empty theme, not the library default. The default dims borders and
  // paints arrows cyan whether or not the author asked for anything, which
  // invents meaning the model never expressed. Only colour the author wrote
  // should reach the screen, so an uncoloured diagram stays uncoloured and
  // inherits the surrounding text style.
  if (Object.keys(art.classDefs ?? {}).length === 0) return art.plain;
  try {
    const lines = lovelyMermaid().toAnsi(art as never, {}) as string[];
    return lines.length === art.plain.length ? lines : art.plain;
  } catch {
    return art.plain;
  }
}
