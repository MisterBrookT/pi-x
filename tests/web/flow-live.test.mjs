// @area tools @speed commit
// brook 11-28: "one opt-in live test (skipped unless PHI_LIVE_WEB=1): a real search on claude model path, codex path,
// Exa, DDG, and report timings." Run: PHI_LIVE_WEB=1 NODE_USE_ENV_PROXY=1 node --test tests/web/flow-live.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { duckDuckGoProvider, exaProvider, providersFor } from "../../plugins/web/search.ts";
import { fetchPage } from "../../plugins/web/fetch.ts";

const live = process.env.PHI_LIVE_WEB === "1";
const providers = {
	claude: providersFor({ provider: "phi-anthropic", id: "claude-opus-5-5" })[0],
	codex: providersFor({ provider: "phi-codex", id: "gpt-6.2-sol" })[0],
	exa: exaProvider,
	duckduckgo: duckDuckGoProvider,
};
for (const [name, p] of Object.entries(providers)) test(`live ${name} search`, { skip: !live }, async () => {
	assert.equal(p.name, name);
	const t0 = Date.now();
	const r = await p.run("Node.js 24 release date", { numResults: 3 });
	console.log(`${name}: ${Date.now() - t0} ms, ${r.results.length} links, answer ${r.answer ? r.answer.length : 0} chars`);
	assert.ok(r.answer || r.results.length);
});

test("live fetch", { skip: !live }, async () => {
	const t0 = Date.now();
	const page = await fetchPage("https://example.com");
	console.log(`fetch: ${Date.now() - t0} ms via ${page.via}`);
	assert.match(page.text, /Example Domain|documentation/i);
});
