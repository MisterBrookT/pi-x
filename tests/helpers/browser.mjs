// One browser per test file, a new context per test (brook 11-27, test audit step 7). Launching costs 70-160 ms; a
// context 40-50 ms. Usage at the top level of a test file:
//   const browser = useBrowser();          // chromium; useBrowser("webkit") for webkit
//   test("...", async t => { const page = await newPage(t, { viewport: { width: 402, height: 874 } }); ... });
import test from "node:test";
import { chromium, webkit } from "playwright";

let shared;
/** Names a setup step that is still waiting after 20 s. On 12-25 one test file ran into its 60 s limit three times without a word;
 *  every wait inside its tests ends sooner, so it stood in the setup. Changes no limit. */
export async function step(name, work) {
	const t = setTimeout(() => console.error(`[setup] still waiting after 20 s: ${name}`), 20_000);
	try { return await work; } finally { clearTimeout(t); }
}
/** Launch once in before(), close in after(); returns a proxy usable like a Browser. */
export function useBrowser(kind = "chromium", options = {}) {
	test.before(async () => { shared = await step(`${kind} starts`, (kind === "webkit" ? webkit : chromium).launch(options)); });
	test.after(() => shared?.close());
	return new Proxy({}, { get: (_, k) => { const v = shared[k]; return typeof v === "function" ? v.bind(shared) : v; } });
}

/** A page in a fresh context, closed when the test ends. */
export async function newPage(t, contextOptions = {}) {
	const ctx = await shared.newContext(contextOptions);
	t.after(() => ctx.close());
	return ctx.newPage();
}
