// @area ui-mac @speed commit
// brook 2026-11-23: "math doesn't render in the phi TUI ... The markdown layer treats \$ and \; as escapes inside math."
// Inside $…$ / $$…$$ no markdown escapes; simple LaTeX -> Unicode; unknown -> raw span; currency, code untouched.
import test from "node:test";
import assert from "node:assert/strict";
import { transformMath, latexToUnicode } from "../../plugins/math/math.ts";

const unesc = s => s.replace(/\\([!-/:-@[-`{-~])/g, "$1"); // what pi's markdown shows

test("brook's string renders and sits on its own line", () => {
	const out = transformMath("Payoff: $$\\$1 \\;\\rightarrow\\; 1\\ \\text{YES} + 1\\ \\text{NO}$$ done");
	assert.equal(unesc(out), "Payoff: \n\n$1 → 1 YES + 1 NO\n\n done");
});
test("currency stays as text", () => {
	for (const s of ["costs $0.30 and $0.70", "only $5", "$5 and $ 6"]) assert.equal(transformMath(s), s);
});
test("inline x^2, \\frac, \\sqrt, subscripts, greek", () => {
	assert.equal(unesc(transformMath("so $x^2$ grows")), "so x² grows");
	assert.equal(latexToUnicode("\\frac{a+b}{2}"), "(a+b)/2");
	assert.equal(latexToUnicode("\\frac{1}{n}"), "1/n");
	assert.equal(latexToUnicode("\\sqrt{x}"), "√x");
	assert.equal(latexToUnicode("x_{i}^{T} \\le \\alpha"), "xᵢ^T ≤ α");
	assert.equal(latexToUnicode("e^{-x}"), "e⁻ˣ");
});
// brook 11-26 (learn): cases and "\\\\" rows showed half-escaped. One line per case; anything unknown is raw in code style.
test("cases: one line per case, cells joined by a comma", () => {
	const out = transformMath(String.raw`$$\text{YES share} = \begin{cases} \$1 & \text{if it happens} \\ \$0 & \text{if not} \end{cases}$$`);
	assert.equal(unesc(out), "YES share =\\\n$1, if it happens\\\n$0, if not");
});
test("an unconvertible span shows its raw LaTeX in code style, never half-escaped", () => {
	const raw = "$\\begin{foo}1 & 0\\end{foo}$";
	assert.equal(transformMath(`m = ${raw}.`), "m = `" + raw + "`.");
	assert.equal(transformMath("$$\\weird{x}$$"), "```latex\n$$\\weird{x}$$\n```");
});
test("code spans and fences are untouched", () => {
	for (const s of ["use `$x^2$` here", "```\n$x^2$\n```", "~~~sh\n$$\\$1$$\n~~~\nafter"]) assert.equal(transformMath(s), s);
	assert.equal(unesc(transformMath("```\n$a$\n```\nand $b^2$")), "```\n$a$\n```\nand b²");
});
// brook 11-27: "\underbrace{W}_{1000\times1000} = ..." showed as a raw latex block. A terminal cannot draw the brace:
// the braced part stays, its label becomes the subscript; \overbrace likewise.
test("underbrace/overbrace: the body with its label as a subscript", () => {
	assert.equal(latexToUnicode(String.raw`\underbrace{W}_{1000\times1000} = \underbrace{A}_{1000\times 8}\;\underbrace{B}_{8\times1000}`),
		"W_(1000×1000) = A_(1000× 8) B_(8×1000)");
	assert.equal(latexToUnicode(String.raw`\overbrace{x+y}^{n}`), "x+yⁿ");
});
// A model-written ```latex / ```math block holding only $$…$$ renders like the bare span; other fences stay code.
test("a latex/math fence holding one $$ span renders; other fences stay", () => {
	assert.equal(unesc(transformMath("```latex\n$$x^2$$\n```")), "x²");
	assert.equal(unesc(transformMath("```math\n$$\\alpha$$\n```\nok")), "α\nok");
	assert.equal(transformMath("```latex\n$$\\weird{x}$$\n```"), "```latex\n$$\\weird{x}$$\n```", "unconvertible stays as it was");
	assert.equal(transformMath("```latex\n\\section{A} $x$\n```"), "```latex\n\\section{A} $x$\n```");
});
