/**
 * Display-only LaTeX math for the Mac TUI. Pi's Markdown has no math: inside `$…$` it eats `\$` and `\;` as escapes.
 * `transformMath` finds `$…$` / `$$…$$` spans (pandoc rule, so currency stays text), skips code, converts simple
 * LaTeX to Unicode, and backslash-escapes the result so the markdown layer shows it as is. A span with anything
 * unknown is shown as its raw LaTeX. The saved message text is never touched (it is a markdown transformer).
 */
import { replaceMath } from "../core/math-spans.ts";

const SYMBOLS: Record<string, string> = {
  rightarrow: "→", to: "→", leftarrow: "←", gets: "←", Rightarrow: "⇒", Leftarrow: "⇐", leftrightarrow: "↔",
  Leftrightarrow: "⇔", implies: "⇒", iff: "⇔", mapsto: "↦", times: "×", cdot: "⋅", div: "÷", le: "≤", leq: "≤",
  ge: "≥", geq: "≥", ne: "≠", neq: "≠", approx: "≈", sim: "∼", equiv: "≡", pm: "±", mp: "∓", infty: "∞",
  sum: "∑", prod: "∏", int: "∫", partial: "∂", nabla: "∇", in: "∈", notin: "∉", subset: "⊂", subseteq: "⊆",
  cup: "∪", cap: "∩", forall: "∀", exists: "∃", neg: "¬", land: "∧", lor: "∨", ldots: "…", cdots: "⋯", dots: "…",
  circ: "∘", degree: "°", prime: "′", emptyset: "∅", propto: "∝", ll: "≪", gg: "≫",
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", varepsilon: "ε", zeta: "ζ", eta: "η", theta: "θ",
  vartheta: "ϑ", iota: "ι", kappa: "κ", lambda: "λ", mu: "μ", nu: "ν", xi: "ξ", pi: "π", rho: "ρ", sigma: "σ",
  tau: "τ", upsilon: "υ", phi: "φ", varphi: "φ", chi: "χ", psi: "ψ", omega: "ω",
  Gamma: "Γ", Delta: "Δ", Theta: "Θ", Lambda: "Λ", Xi: "Ξ", Pi: "Π", Sigma: "Σ", Phi: "Φ", Psi: "Ψ", Omega: "Ω",
  log: "log", ln: "ln", exp: "exp", sin: "sin", cos: "cos", tan: "tan", max: "max", min: "min", lim: "lim",
  quad: " ", qquad: " ", lbrace: "{", rbrace: "}", langle: "⟨", rangle: "⟩", vert: "|", mid: "|",
};
const TEXT_ARG = new Set(["text", "mathrm", "mathbf", "mathit", "textbf", "textit", "operatorname", "mathsf", "mathtt", "boldsymbol"]);
const SUP: Record<string, string> = Object.fromEntries([..."0123456789+-=()niabcdehijklmoprstuvwxyz"].map((c, i) => [c, "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿⁱᵃᵇᶜᵈᵉʰⁱʲᵏˡᵐᵒᵖʳˢᵗᵘᵛʷˣʸᶻ"[i]]));
const SUB: Record<string, string> = Object.fromEntries([..."0123456789+-=()aehijklmnoprstuvx"].map((c, i) => [c, "₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ₐₑₕᵢⱼₖₗₘₙₒₚᵣₛₜᵤᵥₓ"[i]]));

class Unsupported extends Error {}

/** Simple LaTeX -> Unicode text; throws Unsupported on anything it can't do faithfully. */
export function latexToUnicode(src: string): string {
  let i = 0;
  const fail = (): never => { throw new Unsupported(); };
  const group = (): string => { // at "{": parse to matching "}"
    i++;
    const out = seq(true);
    if (src[i] !== "}") fail();
    i++;
    return out;
  };
  const rawGroup = (): string => { // \text{...}: literal content, nested braces kept balanced
    if (src[i] !== "{") fail();
    let depth = 0, out = "";
    for (; i < src.length; i++) {
      const c = src[i];
      if (c === "\\" && i + 1 < src.length) { out += src[++i]; continue; }
      if (c === "{") { if (depth++ > 0) out += c; continue; }
      if (c === "}") { if (--depth === 0) { i++; return out; } out += c; continue; }
      out += c;
    }
    return fail();
  };
  const skipSpace = () => { while (/\s/.test(src[i] ?? "")) i++; };
  const arg = (): string => { // a command's argument: a {group} or one token
    skipSpace();
    if (i >= src.length) fail();
    if (src[i] === "{") return group();
    return atom();
  };
  const command = (): string => {
    i++; // past "\"
    const m = /^[A-Za-z]+/.exec(src.slice(i));
    if (!m) {
      const c = src[i++];
      if (c === undefined) fail();
      if (c === ";" || c === "," || c === ":" || c === " " || c === ">") return " ";
      if (c === "!") return "";
      if (c === "\\") return ROW; // "\\\\" line break
      if ("$%&_#{}|".includes(c)) return c;
      return fail();
    }
    const name = m[0];
    i += name.length;
    if (TEXT_ARG.has(name)) { skipSpace(); return name.startsWith("text") ? rawGroup() : arg(); }
    if (name === "frac" || name === "dfrac" || name === "tfrac") { const a = arg(), b = arg(); return `${wrap(a)}/${wrap(b)}`; }
    if (name === "sqrt") { skipSpace(); if (src[i] === "[") fail(); return `√${wrap(arg())}`; }
    // No brace in a terminal: keep the braced part; its _{label} / ^{label} follows as a normal script.
    if (name === "underbrace" || name === "overbrace") return arg();
    if (name === "begin") return environment();
    if (name === "left" || name === "right") { skipSpace(); if (src[i] === ".") { i++; return ""; } return src[i] === "\\" ? command() : src[i++] ?? fail(); }
    if (name in SYMBOLS) return SYMBOLS[name];
    return fail();
  };
  // brook 11-26 (learn): \begin{cases} ... \\ ... \end{cases} showed half-escaped. Rows split on top-level \\,
  // cells on &; each row becomes its own line ("$1, if it happens"). Other environments: rows, cells spaced.
  const environment = (): string => {
    skipSpace();
    const env = rawGroup();
    if (!ENVS.has(env)) fail();
    if (env === "array") { skipSpace(); if (src[i] === "{") rawGroup(); }
    const endTag = `\\end{${env}}`, beginTag = `\\begin{${env}}`;
    let depth = 1, j = i;
    for (; j < src.length; j++) {
      if (src.startsWith(beginTag, j)) depth++;
      else if (src.startsWith(endTag, j) && --depth === 0) break;
    }
    if (depth) fail();
    const body = src.slice(i, j);
    i = j + endTag.length;
    const rows = splitTop(body, "\\\\").map(r => r.trim()).filter(Boolean)
      .map(r => splitTop(r, "&").map(c => latexToUnicode(c)).filter(Boolean).join(env === "cases" ? ", " : "  "));
    return ROW + rows.join(ROW) + ROW;
  };
  const atom = (): string => {
    const c = src[i];
    if (c === "\\") return command();
    if (c === "{") return group();
    if (c === "}" || c === "&" || c === "^" || c === "_" || c === "%" || c === "#" || c === "~") fail();
    i++;
    return c;
  };
  const script = (map: Record<string, string>, mark: string): string => {
    i++;
    const a = arg();
    const chars = [...a];
    if (chars.length && chars.every((ch) => map[ch])) return chars.map((ch) => map[ch]).join("");
    return chars.length === 1 ? `${mark}${a}` : `${mark}(${a})`;
  };
  function seq(inGroup: boolean): string {
    let out = "";
    while (i < src.length) {
      const c = src[i];
      if (c === "}") { if (inGroup) return out; fail(); }
      if (c === "^") { out += script(SUP, "^"); continue; }
      if (c === "_") { out += script(SUB, "_"); continue; }
      if (/\s/.test(c)) { out += " "; i++; continue; }
      out += atom();
    }
    if (inGroup) fail();
    return out;
  }
  return seq(false).replace(/[ \t\n]+/g, " ").split(ROW).map(l => l.trim()).filter(Boolean).join(ROW);
}

/** Row break inside a converted span; renderSpan turns it into a markdown hard break. */
const ROW = "\u0001";
const ENVS = new Set(["cases", "aligned", "align", "align*", "gathered", "gather", "gather*", "split", "array", "matrix", "pmatrix", "bmatrix", "vmatrix"]);
/** Split at `sep` outside {…}; `\\x` escapes other than the separator stay in place. */
function splitTop(s: string, sep: string): string[] {
  const out: string[] = []; let depth = 0, cur = "";
  for (let k = 0; k < s.length; k++) {
    if (depth === 0 && s.startsWith(sep, k)) { out.push(cur); cur = ""; k += sep.length - 1; continue; }
    const c = s[k];
    if (c === "\\") { cur += s.slice(k, k + 2); k++; continue; }
    if (c === "{") depth++; else if (c === "}") depth--;
    cur += c;
  }
  out.push(cur);
  return out;
}

const wrap = (s: string) => (/^[\p{L}\p{N}.′]+$/u.test(s) || /^\(.*\)$/.test(s) ? s : `(${s})`);
/** Backslash-escape ASCII punctuation so pi's markdown shows the text literally. */
const literal = (s: string) => s.replace(/[!-/:-@[-`{-~]/g, (c) => `\\${c}`);

function renderSpan(tex: string, display: boolean): string | null {
  try {
    const rows = latexToUnicode(tex).split(ROW);
    return display ? rows.map(literal).join("\\\n") : literal(rows.join("; "));
  } catch (e) { if (e instanceof Unsupported) return null; throw e; }
}
/** brook 11-26: a span that can't be converted shows raw, in code style, never half-escaped. */
function rawSpan(span: string, display: boolean): string {
  if (display) return "```latex\n" + span.trim() + "\n```";
  const ticks = span.includes("`") ? "`` " : "`";
  return ticks + span + (ticks === "`" ? "`" : " ``");
}

/** Markdown -> markdown with math spans rendered; fenced code untouched (detector shared with the phone page). */
export function transformMath(markdown: string): string {
  // A bare span that can't be converted shows raw in code style; a latex fence that can't stays as it was.
  return replaceMath(markdown, (tex, display, source) => renderSpan(tex, display) ?? (source.startsWith("$") ? rawSpan(source, display) : null));
}
