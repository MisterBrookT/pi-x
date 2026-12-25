// Which test files need a phi checkout (separate.md, 2026-12-25): pi-x's own tests run alone and are required; the rest run in
// one separate job against phi's newest main (scripts/link-base.mjs). Read from what a test and its helpers import or
// name, so there is no list to keep: a path in one of phi's folders that this repo does not have itself is phi's.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, normalize, sep } from "node:path";

/** The folders link-base.mjs fills from phi. */
const LINKED = /^(plugins\/(core|remote)|state|apps|assets|scripts|tests\/(helpers|fixtures))\//;
const RELATIVE = /["'`]((?:\.\.?\/)+[\w./-]+\.\w+)["'`]/g;
/** A file beside the test, started by path: join(here, "fixtures/hub.mjs"). */
const BESIDE = /["'`]([\w-][\w.-]*(?:\/[\w.-]+)*\.(?:mjs|js|ts))["'`]/g;
const NAMED = /["'`]((?:plugins\/(?:core|remote)|state|apps|assets)\/[\w./-]+\.\w+)["'`]/g;

/** -> the phi files `file` needs (repo-relative), through its own test helpers. `root` = the repo. */
export function phiFilesOf(root) {
	const real = realpathSync(root), memo = new Map();
	const own = p => { try { const r = realpathSync(join(root, p)); return r.startsWith(real + sep) && !r.startsWith(join(real, ".base") + sep); } catch { return false; } };
	/** The repo paths a file's text may mean. A script a test runs from the repo's root names its imports from there. */
	const paths = (file, text) => [...text.matchAll(RELATIVE)].flatMap(([, s]) => [normalize(join(dirname(file), s)), normalize(s)]);
	const beside = (file, text) => [...text.matchAll(BESIDE)].map(([, s]) => normalize(join(dirname(file), s))).filter(p => p !== file && own(p));
	const isTestCode = p => p.startsWith("tests/") && /\.(mjs|js|ts)$/.test(p);
	return function needs(file) {
		if (memo.has(file)) return memo.get(file);
		const out = new Set(), text = readFileSync(join(root, file), "utf8"), named = paths(file, text);
		memo.set(file, out);
		for (const p of [...named.filter(own), ...beside(file, text)]) if (isTestCode(p)) for (const n of needs(p)) out.add(n);
		for (const p of named) if (!own(p) && LINKED.test(p)) out.add(p);
		for (const [, p] of text.matchAll(NAMED)) if (!own(p)) out.add(p);
		return out;
	};
}

/** Is a phi checkout linked in (link-base.mjs)? */
export const phiLinked = root => existsSync(join(root, "plugins/core"));
