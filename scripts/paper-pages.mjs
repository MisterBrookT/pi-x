#!/usr/bin/env node
// brook 12-20 (paper-panel, FinBench Round 2): "The page check trusted the editor's text: it said the body ends on p8,
// but its own commit had Limitations on p9." The real check: build the paper, find the page where the body ends with
// pdftotext per page, compare with the goal's limit. paper-panel's `pages` run state calls it; its JSON stdout is the result.
//   node scripts/paper-pages.mjs --paper <main.tex or dir> [--build "<cmd>"] [--pages "body <= 8, ends before Limitations|References"]
//   node scripts/paper-pages.mjs --pdf <file.pdf> --pages "..."       (no build)
// A failed build is a miss too (ok false, why). Out: { ok, checked, bodyEnd, limit, marker, markerPage, pages, why }. No --pages (an old goal) -> { ok: true, checked: false }.
// The build command is split on spaces and run without a shell, in the paper's folder. Exit 0 whenever it could judge;
// exit 1 when it cannot judge (no PDF, pdftotext missing) (the run state's error path).
import { execFileSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_MARKERS = ["Limitations", "References", "Bibliography", "Acknowledgments", "Acknowledgements", "Broader Impact", "Appendix"];

/** "body <= 8, ends before Limitations|References" -> { limit: 8, markers }. */
export function parsePages(spec) {
	const limit = /<=?\s*(\d+)/.exec(spec)?.[1] ?? /\b(\d+)\b/.exec(spec)?.[1];
	const before = /ends?\s+(?:before|at)\s+(.+)$/i.exec(spec)?.[1];
	const markers = before ? before.split(/\s*[|,/]\s*|\s+or\s+/).map(s => s.trim().replace(/\.$/, "")).filter(Boolean) : DEFAULT_MARKERS;
	return { limit: limit === undefined ? undefined : Number(limit), markers };
}

const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Per-page text -> where the body ends: the first page with a heading line (optionally numbered) naming a marker.
 * A heading that is the page's first line means the body ended on the page before. */
export function bodyEnd(pageTexts, markers) {
	const head = new RegExp(`^\\s*(?:[A-Z]|\\d+)?(?:\\.\\d+)*\\.?\\s*(${markers.map(esc).join("|")})\\b[^\\n]{0,40}$`, "i");
	for (let p = 0; p < pageTexts.length; p++) {
		const lines = pageTexts[p].split("\n").filter(l => l.trim());
		const i = lines.findIndex(l => head.test(l));
		if (i < 0) continue;
		const marker = head.exec(lines[i])[1];
		return { markerPage: p + 1, marker, bodyEnd: i === 0 && p > 0 ? p : p + 1 };
	}
	return { markerPage: undefined, marker: undefined, bodyEnd: pageTexts.length };
}

export function pdfPages(pdf) {
	const info = execFileSync("pdfinfo", [pdf], { encoding: "utf8" });
	const n = Number(/^Pages:\s+(\d+)/m.exec(info)?.[1] ?? 0);
	return Array.from({ length: n }, (_, i) => execFileSync("pdftotext", ["-f", String(i + 1), "-l", String(i + 1), "-layout", pdf, "-"], { encoding: "utf8" }));
}

/** The pages check on per-page text. */
export function judge(pageTexts, spec) {
	const { limit, markers } = parsePages(spec);
	const b = bodyEnd(pageTexts, markers);
	const ok = limit === undefined || b.bodyEnd <= limit;
	const why = ok ? `body ends on p${b.bodyEnd}${limit === undefined ? "" : ` (limit ${limit})`}` :
		`body ends on p${b.bodyEnd}, over the limit of ${limit}${b.marker ? ` (${b.marker} starts on p${b.markerPage})` : " (no end heading found)"}`;
	return { ok, checked: true, limit, ...b, pages: pageTexts.length, why };
}

const arg = (a, k) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] ?? "" : undefined; };
const expand = p => resolve(p.replace(/^~(?=\/|$)/, homedir()));

/** Build the paper (argv split on spaces, no shell, in its folder) -> the PDF path, or a failed result. */
function buildPdf(paperArg, build) {
	const paper = paperArg.trim().split(/\s+/)[0] ?? "";
	if (!paper) throw new Error("the goal has Pages: but no Paper:");
	let tex = expand(paper);
	if (existsSync(tex) && statSync(tex).isDirectory()) tex = join(tex, "main.tex");
	const dir = dirname(tex);
	if (build) {
		const [cmd, ...args] = build.split(/\s+/);
		try { execFileSync(cmd, args, { cwd: dir, stdio: ["ignore", "ignore", "pipe"], timeout: 10 * 60_000 }); }
		catch (e) { return { ok: false, checked: true, why: `build failed (${build} in ${dir}): ${(e.stderr?.toString() || e.message).slice(-1500)}` }; }
	}
	return join(dir, basename(tex).replace(/\.tex$/, "") + ".pdf");
}

function main(argv) {
	const pages = arg(argv, "--pages")?.trim();
	if (!pages) return { ok: true, checked: false, why: "the goal has no Pages: part" };
	const build = arg(argv, "--build")?.trim();
	const pdf = arg(argv, "--pdf") ?? buildPdf(arg(argv, "--paper") ?? "", build);
	if (typeof pdf !== "string") return pdf;
	if (!existsSync(pdf)) throw new Error(`no PDF at ${pdf}`);
	return { ...judge(pdfPages(pdf), pages), pdf, build: build || undefined };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	try { process.stdout.write(JSON.stringify(main(process.argv.slice(2))) + "\n"); }
	catch (e) { process.stderr.write(`paper-pages: ${e.stderr?.toString().slice(-1500) || e.message}\n`); process.exit(1); }
}
