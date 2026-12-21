// web_search providers. Per query: the session model's own search (Claude or Codex), then Exa's free MCP, then DuckDuckGo.
// Network goes through global fetch, which Pi routes through http(s)_proxy (plain node: NODE_USE_ENV_PROXY=1).
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { modelIdFor } from "../shared/models.ts";

interface Hit { title: string; url: string; snippet: string }
export interface Found { provider: string; answer?: string; results: Hit[] }
export interface Opts { numResults: number; signal?: AbortSignal; fetch?: typeof fetch }
export type Provider = { name: string; run: (query: string, opts: Opts) => Promise<Found> };

const TIMEOUT_MS = 60_000;
const signalOf = (s?: AbortSignal, ms = TIMEOUT_MS) => (s ? AbortSignal.any([s, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms));
const redact = (m: string) => m.replace(/(Bearer\s+|sk-ant-\w+-)[\w.-]+/gi, "$1[redacted]");

async function post(url: string, headers: Record<string, string>, body: unknown, opts: Opts, ms?: number): Promise<string> {
  const res = await (opts.fetch ?? fetch)(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body), signal: signalOf(opts.signal, ms) });
  const text = await res.text();
  if (!res.ok) throw new Error(redact(`HTTP ${res.status}: ${text.slice(0, 200)}`));
  return text;
}

/** Each `data:` JSON payload of an SSE body (or the body itself when it is plain JSON). */
function sseEvents(text: string): any[] {
  const t = text.trim();
  if (t.startsWith("{")) try { return [JSON.parse(t)]; } catch { /* fall through */ }
  return t.split("\n").filter(l => l.startsWith("data:")).flatMap(l => { try { return [JSON.parse(l.slice(5))]; } catch { return []; } });
}

function dedupe(hits: Hit[], n: number): Hit[] {
  const seen = new Set<string>();
  return hits.filter(h => h.url && !seen.has(h.url) && seen.add(h.url)).slice(0, n);
}

// ---- Claude: Messages API web_search tool on the Claude Code subscription login ----
export function parseAnthropic(text: string, n: number): Found {
  let answer = "";
  const hits: Hit[] = [];
  for (const e of sseEvents(text)) {
    if (e.type === "error") throw new Error(e.error?.message ?? "Anthropic stream error");
    const blocks = e.type === "message" ? e.content : e.type === "content_block_start" ? [e.content_block] : [];
    for (const b of blocks ?? []) {
      if (b?.type === "text") answer += b.text ?? "";
      if (b?.type === "web_search_tool_result" && Array.isArray(b.content)) for (const r of b.content) hits.push({ title: r.title || r.url, url: r.url, snippet: "" });
      for (const c of b?.citations ?? []) if (c.url) hits.unshift({ title: c.title || c.url, url: c.url, snippet: c.cited_text ?? "" });
    }
    if (e.type === "content_block_delta" && e.delta?.type === "text_delta") answer += e.delta.text ?? "";
    const c = e.type === "content_block_delta" && e.delta?.type === "citations_delta" ? e.delta.citation : undefined;
    if (c?.url) hits.unshift({ title: c.title || c.url, url: c.url, snippet: c.cited_text ?? "" });
  }
  return { provider: "claude", answer: answer.trim() || undefined, results: dedupe(hits, n) };
}

export const claudeProvider = (model: string, token: () => Promise<string>): Provider => ({
  name: "claude",
  run: async (query, opts) => parseAnthropic(await post("https://api.anthropic.com/v1/messages", {
    Authorization: `Bearer ${await token()}`,
    "anthropic-version": "2023-06-01",
    "anthropic-beta": "claude-code-20250219,oauth-2025-04-20",
    "user-agent": "claude-cli/2.1.322 (external, cli)",
    "x-app": "cli",
  }, {
    model,
    max_tokens: 4096,
    // OAuth requests without the Claude Code identity are refused (an opaque 429).
    system: [{ type: "text", text: "You are Claude Code, Anthropic's official CLI for Claude." }],
    messages: [{ role: "user", content: `Search the web and answer concisely with cited sources (about ${opts.numResults}): ${query}` }],
    tools: [{ type: "web_search_20260209", name: "web_search", max_uses: 3, allowed_callers: ["direct"] }],
    stream: true,
  }, opts), opts.numResults),
});

// ---- Codex: ChatGPT Responses web_search on the ~/.codex login ----
const jwt = (t: string): any => { try { return JSON.parse(Buffer.from(t.split(".")[1]!, "base64url").toString()); } catch { return {}; } };

/** The ~/.codex access token, read per call; undefined when missing or within a minute of expiry.
 * ~/.codex is the one ChatGPT login (brook 11-27): the Codex CLI, phi-codex and the hub's usage poll refresh it. */
function codexHomeToken(home = join(homedir(), ".codex"), now = Date.now()): string | undefined {
  try {
    const token = JSON.parse(readFileSync(join(home, "auth.json"), "utf8"))?.tokens?.access_token;
    return typeof token === "string" && Number(jwt(token).exp) * 1000 > now + 60_000 ? token : undefined;
  } catch { return undefined; }
}

export function parseCodex(text: string, n: number): Found {
  let output: any[] = [];
  const items: any[] = [];
  for (const e of sseEvents(text)) {
    if (Array.isArray(e.output)) output = e.output;
    if (e.type === "response.output_item.done" && e.item) items.push(e.item);
    if ((e.type === "response.completed" || e.type === "response.done") && Array.isArray(e.response?.output)) output = e.response.output;
  }
  if (!output.length) output = items;
  let answer = "";
  const hits: Hit[] = [];
  const clean = (u: string) => u.replace(/[?&]utm_source=openai$/, "");
  for (const item of output) {
    if (item?.type === "message") for (const part of item.content ?? []) {
      answer += part.text ?? "";
      for (const a of part.annotations ?? []) if (a.type === "url_citation") hits.push({ title: a.title || a.url, url: clean(a.url), snippet: "" });
    }
    if (item?.type === "web_search_call") for (const s of item.action?.sources ?? []) if (s.url) hits.push({ title: s.title || s.url, url: clean(s.url), snippet: "" });
  }
  return { provider: "codex", answer: answer.trim() || undefined, results: dedupe(hits, n) };
}

export const codexProvider = (model: string, token: () => string | undefined): Provider => ({
  name: "codex",
  async run(query, opts) {
    const key = token();
    if (!key) throw new Error("no fresh ~/.codex login");
    const account = jwt(key)["https://api.openai.com/auth"]?.chatgpt_account_id;
    return parseCodex(await post("https://chatgpt.com/backend-api/codex/responses", {
      Authorization: `Bearer ${key}`, originator: "pi", "OpenAI-Beta": "responses=experimental", ...(account ? { "chatgpt-account-id": account } : {}),
    }, {
      model,
      instructions: `Search the web and answer concisely, grounded only in the results, with about ${opts.numResults} cited sources.`,
      input: [{ role: "user", content: [{ type: "input_text", text: query }] }],
      tools: [{ type: "web_search" }],
      include: ["web_search_call.action.sources"],
      // brook 11-27: search felt stuck (~14 s a query at the default effort); low is ~7 s with the same sources.
      reasoning: { effort: "low" },
      store: false, stream: true, tool_choice: "required",
    }, opts), opts.numResults);
  },
});

// ---- Exa free MCP ----
export function parseExa(text: string, n: number): Found {
  const rpc = sseEvents(text).find(e => e.result || e.error);
  if (!rpc) throw new Error("Exa: empty response");
  if (rpc.error) throw new Error(`Exa: ${rpc.error.message ?? "error"}`);
  if (rpc.result._meta?.["ai.exa/rateLimited"] || rpc.result.isError) throw new Error(`Exa: ${rpc.result.content?.[0]?.text ?? "rate limited"}`);
  const body: string = rpc.result.content?.find((c: any) => c.type === "text")?.text ?? "";
  const hits = body.split(/^(?=Title: )/m).map(block => {
    const url = block.match(/^URL: (.+)/m)?.[1]?.trim() ?? "";
    const title = block.match(/^Title: (.+)/m)?.[1]?.trim() || url;
    const text = block.split(/\n(?:Text|Highlights):\s*/)[1] ?? "";
    return { title, url, snippet: text.replace(/\n---\s*$/, "").replace(/\s+/g, " ").trim().slice(0, 300) };
  });
  return { provider: "exa", results: dedupe(hits, n) };
}

export const exaProvider: Provider = {
  name: "exa",
  run: async (query, opts) => parseExa(await post("https://mcp.exa.ai/mcp", { Accept: "application/json, text/event-stream" },
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "web_search_exa", arguments: { query, numResults: opts.numResults } } }, opts, 20_000), opts.numResults),
};

// ---- DuckDuckGo HTML ----
const unhtml = (s: string) => s.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#x?27;/g, "'").replace(/\s+/g, " ").trim();

export function parseDuckDuckGo(html: string, n: number): Found {
  if (/anomaly-modal|challenge-form/.test(html)) throw new Error("DuckDuckGo bot check");
  const hits: Hit[] = [];
  for (const block of html.split(/class="result results_links/).slice(1)) {
    if (/result--ad/.test(block.slice(0, 200))) continue;
    const a = block.match(/class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
    if (!a) continue;
    let url = a[1]!.replace(/&amp;/g, "&");
    try { const u = new URL(url, "https://html.duckduckgo.com"); url = u.searchParams.get("uddg") ?? u.href; } catch { continue; }
    hits.push({ title: unhtml(a[2]!), url, snippet: unhtml(block.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/)?.[1] ?? "") });
  }
  return { provider: "duckduckgo", results: dedupe(hits.filter(h => /^https?:/.test(h.url)), n) };
}

export const duckDuckGoProvider: Provider = {
  name: "duckduckgo",
  async run(query, opts) {
    const res = await (opts.fetch ?? fetch)(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
      headers: { Accept: "text/html", "User-Agent": "Mozilla/5.0 (compatible; phi/1.0)" }, signal: signalOf(opts.signal, 20_000),
    });
    if (!res.ok || res.status === 202) throw new Error(`DuckDuckGo HTTP ${res.status}`);
    return parseDuckDuckGo(await res.text(), opts.numResults);
  },
};

// ---- chain ----
type Model = { provider?: string; id?: string } | undefined;

/** The chain for this session model: its own provider's search first, then Exa, then DuckDuckGo. */
export function providersFor(model: Model, deps: { pi?: Pick<ExtensionAPI, "events">; claudeToken?: () => Promise<string>; codexToken?: () => string | undefined } = {}): Provider[] {
  const tag = `${model?.provider ?? ""} ${model?.id ?? ""}`;
  const first: Provider[] = [];
  if (/anthropic|claude/i.test(tag)) {
    // The login comes from Pi (the session's model registry asks whichever plugin owns the provider).
    const token = deps.claudeToken ?? (async () => { throw new Error("no Claude login for web search"); });
    first.push(claudeProvider(/claude/i.test(model?.id ?? "") ? model!.id! : "claude-sonnet-5-5", token));
  } else if (/openai|codex|gpt/i.test(tag)) {
    // The `search` role comes from an installed plugin (phi-codex); without one, the codex path is skipped (repo split, 12-10).
    let id: string | undefined = /gpt/i.test(model?.id ?? "") && !/pro|ultra|astra/i.test(model!.id!) ? model!.id! : undefined;
    if (!id && deps.pi) {
      try { id = modelIdFor("search", undefined, deps.pi); }
      catch (error) { if (!(error instanceof Error && error.message.startsWith("no model role search"))) throw error; }
    }
    if (id) first.push(codexProvider(id, deps.codexToken ?? (() => codexHomeToken())));
  }
  return [...first, exaProvider, duckDuckGoProvider];
}

/** Try each provider in turn; an error, timeout, or empty result falls to the next. */
export async function searchChain(query: string, providers: Provider[], opts: Opts): Promise<Found & { errors: string[] }> {
  const errors: string[] = [];
  for (const p of providers) {
    if (opts.signal?.aborted) break;
    try {
      const found = await p.run(query, opts);
      if (found.answer || found.results.length) return { ...found, errors };
      errors.push(`${p.name}: no results`);
    } catch (e) {
      errors.push(`${p.name}: ${redact(e instanceof Error ? e.message : String(e))}`);
    }
  }
  throw new Error(errors.join("; ") || "aborted");
}
