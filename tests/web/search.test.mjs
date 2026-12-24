// @area tools @speed commit
// brook 11-28: "Rewrite plugins/web/ as a minimal web plugin. web_search({queries, numResults}): queries run in parallel;
// provider chain per query: the current session model's own search (Claude OAuth web_search tool, or Codex Responses
// web_search on ~/.codex), then Exa free MCP, then DuckDuckGo html. Fall to next on error, 401, timeout, or empty.
// Unified shape {provider, answer?, results}; output names which provider answered." All offline: fetch is stubbed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setKnobs } from "../helpers/knobs-file.mjs";
import { duckDuckGoProvider, exaProvider, parseAnthropic, parseCodex, parseDuckDuckGo, parseExa, providersFor, searchChain, claudeProvider, codexProvider } from "../../plugins/web/search.ts";
import { webSearchTool } from "../../plugins/web/index.ts";

const sse = (...events) => events.map(e => `event: x\ndata: ${JSON.stringify(e)}\n`).join("\n");
const reply = (body, status = 200) => new Response(body, { status });
const EXA = sse({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "Title: Node 24\nURL: https://nodejs.org/24\nPublished: N/A\nHighlights:\nNode 24 is out.\n\n---\n\nTitle: Changelog\nURL: https://github.com/nodejs/node\nText: All the changes\n---" }] } });
const DDG = readFileSync(new URL("./fixtures/ddg.html", import.meta.url), "utf8");

test("Anthropic stream: answer text, citations first, then search results", () => {
	const r = parseAnthropic(sse(
		{ type: "content_block_start", content_block: { type: "server_tool_use", name: "web_search" } },
		{ type: "content_block_start", content_block: { type: "web_search_tool_result", content: [{ type: "web_search_result", url: "https://b.test", title: "B" }] } },
		{ type: "content_block_start", content_block: { type: "text", text: "" } },
		{ type: "content_block_delta", delta: { type: "text_delta", text: "Node 24 " } },
		{ type: "content_block_delta", delta: { type: "citations_delta", citation: { type: "web_search_result_location", url: "https://a.test", title: "A", cited_text: "quote" } } },
		{ type: "content_block_delta", delta: { type: "text_delta", text: "is LTS." } },
	), 5);
	assert.equal(r.provider, "claude");
	assert.equal(r.answer, "Node 24 is LTS.");
	assert.deepEqual(r.results.map(h => h.url), ["https://a.test", "https://b.test"]);
	assert.equal(r.results[0].snippet, "quote");
});

test("Codex stream: answer, url citations and search sources, utm stripped", () => {
	const r = parseCodex(sse({ type: "response.completed", response: { output: [
		{ type: "web_search_call", action: { sources: [{ url: "https://s.test" }] } },
		{ type: "message", content: [{ text: "Answer.", annotations: [{ type: "url_citation", url: "https://a.test/?utm_source=openai", title: "A" }] }] },
	] } }), 5);
	assert.equal(r.answer, "Answer.");
	assert.deepEqual(r.results.map(h => h.url), ["https://s.test", "https://a.test/"]);
});

test("Exa MCP: Title/URL blocks become links with snippets; rate limit is an error", () => {
	const r = parseExa(EXA, 5);
	assert.deepEqual(r, { provider: "exa", results: [
		{ title: "Node 24", url: "https://nodejs.org/24", snippet: "Node 24 is out." },
		{ title: "Changelog", url: "https://github.com/nodejs/node", snippet: "All the changes" },
	] });
	assert.throws(() => parseExa(sse({ result: { _meta: { "ai.exa/rateLimited": true }, content: [] } }), 5), /Exa/);
});

test("DuckDuckGo html (real page fixture): decoded uddg links; bot check is an error", () => {
	const r = parseDuckDuckGo(DDG, 5);
	assert.equal(r.provider, "duckduckgo");
	assert.equal(r.results[0].url, "https://nodejs.org/");
	assert.ok(r.results[0].title && r.results[0].snippet);
	assert.throws(() => parseDuckDuckGo('<div class="anomaly-modal__box">', 5), /bot check/);
});

test("the chain starts with the session model's own provider", () => {
	assert.deepEqual(providersFor({ provider: "phi-anthropic", id: "claude-opus-5-5" }).map(p => p.name), ["claude", "exa", "duckduckgo"]);
	assert.deepEqual(providersFor({ provider: "phi-codex", id: "gpt-6.2-sol" }).map(p => p.name), ["codex", "exa", "duckduckgo"]);
	assert.deepEqual(providersFor({ provider: "ollama", id: "llama" }).map(p => p.name), ["exa", "duckduckgo"]);
});

// brook 2026-12-25 (pi-x works without phi): the role is read from config.json, with no Phi host to ask.
test("search uses the `search` role only when the session model cannot search", async () => {
	const asked = async id => {
		let body;
		const chain = providersFor({ provider: "phi-codex", id }, { codexToken: () => "a.e30.b" });
		await searchChain("node", chain.slice(0, 1), { numResults: 1, fetch: async (_u, init) => { body = JSON.parse(init.body); throw new Error("stop"); } }).catch(() => {});
		return body?.model;
	};
	setKnobs({}, { models: { search: { provider: "phi-codex", family: "sol", version: "gpt-search" } } });
	assert.equal(await asked(undefined), "gpt-search");
	assert.equal(await asked("gpt-6.2-pro"), "gpt-search");
	assert.equal(await asked("gpt-6.2-sol"), "gpt-6.2-sol");
	setKnobs(undefined);
	assert.match(await asked(undefined), /^gpt-[\d.]+-sol$/, "the default role");
});

/** A fetch that routes by host. */
const router = (routes, calls = []) => async (url, init) => {
	const host = new URL(String(url)).hostname;
	calls.push(host);
	const route = routes[host];
	if (!route) throw new Error(`unexpected ${host}`);
	return route(url, init);
};

test("Claude 401 falls to Exa; the request carries the OAuth betas and Claude Code system prompt", async () => {
	let sent;
	const calls = [];
	const f = router({ "api.anthropic.com": (_u, init) => { sent = init; return reply("unauthorized", 401); }, "mcp.exa.ai": () => reply(EXA) }, calls);
	const r = await searchChain("node", [claudeProvider("claude-opus-5-5", async () => "sk-ant-oat01-x"), exaProvider, duckDuckGoProvider], { numResults: 5, fetch: f });
	assert.equal(r.provider, "exa");
	assert.match(r.errors[0], /^claude: HTTP 401/);
	assert.deepEqual(calls, ["api.anthropic.com", "mcp.exa.ai"]);
	assert.match(sent.headers["anthropic-beta"], /claude-code-20250219,oauth-2025-04-20/);
	const body = JSON.parse(sent.body);
	assert.equal(body.tools[0].type, "web_search_20260209");
	assert.match(body.system[0].text, /^You are Claude Code/);
});

test("Codex uses low effort; Exa down and empty fall through to DuckDuckGo", async () => {
	let body;
	const f = router({
		"chatgpt.com": (_u, init) => { body = JSON.parse(init.body); return reply(sse({ type: "response.completed", response: { output: [] } })); },
		"mcp.exa.ai": () => reply("bad gateway", 502),
		"html.duckduckgo.com": () => reply(DDG),
	});
	const r = await searchChain("node", [codexProvider("gpt-x", () => "a.e30.b"), exaProvider, duckDuckGoProvider], { numResults: 3, fetch: f });
	assert.equal(body.reasoning.effort, "low");
	assert.equal(r.provider, "duckduckgo");
	assert.deepEqual(r.errors.map(e => e.split(":")[0]), ["codex", "exa"]);
	await assert.rejects(searchChain("node", [exaProvider], { numResults: 3, fetch: router({ "mcp.exa.ai": () => reply("x", 500) }) }), /exa: HTTP 500/);
});

test("web_search runs queries in parallel, keeps their order, and names the provider", async () => {
	let open = 0, peak = 0;
	const slow = { name: "exa", run: async (q) => { open++; peak = Math.max(peak, open); await new Promise(r => setTimeout(r, 20)); open--; return { provider: "exa", results: [{ title: q, url: `https://${q}.test`, snippet: "" }] }; } };
	const tool = webSearchTool(() => [slow]);
	const r = await tool.execute("1", tool.prepareArguments({ query: "a", queries: ["b", "c"] }), new AbortController().signal, undefined, {});
	assert.equal(peak, 3);
	const t = r.content[0].text;
	assert.ok(t.indexOf("## a (via exa)") < t.indexOf("## b (via exa)") && t.indexOf("## b") < t.indexOf("## c"));
	assert.deepEqual(r.details.providers, ["exa", "exa", "exa"]);
});

test("tool descriptions stay short (sent on every request)", () => {
	const tool = webSearchTool();
	const n = tool.description.length + JSON.stringify(tool.parameters).length;
	assert.ok(n < 400, `${n}`);
	assert.deepEqual(Object.keys(tool.parameters.properties).sort(), ["numResults", "queries"]);
});
