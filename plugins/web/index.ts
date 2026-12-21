// web_search and fetch_content. Providers live in search.ts, page fetching in fetch.ts.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { withPhiToolGuidance } from "../shared/tool-guidance.ts";
import { hostServices, withSpecialistExposure } from "../shared/host-services.ts";
import { fetchPage, findParagraphs, MAX_CHARS, type FetchDeps } from "./fetch.ts";
import { providersFor, searchChain, type Provider } from "./search.ts";

type Tool = Parameters<ExtensionAPI["registerTool"]>[0];
const text = (t: string, details: Record<string, unknown> = {}) => ({ content: [{ type: "text" as const, text: t }], details });
type WebHost = { nativeCallText?: (name: string, args: unknown, theme: unknown) => string };
const strings = (v: unknown): string[] => (typeof v === "string" ? [v] : Array.isArray(v) ? v : []).filter((s): s is string => typeof s === "string" && !!s.trim());

const searchProviders = (pi?: Pick<ExtensionAPI, "events">) => (ctx: ExtensionContext) => providersFor(ctx?.model, { pi, claudeToken: async () => {
  const key = await ctx?.modelRegistry?.getApiKeyForProvider(ctx.model?.provider ?? "");
  if (!key) throw new Error("no Claude login for web search");
  return key;
} });

export function webSearchTool(chain: (ctx: ExtensionContext) => Provider[] = searchProviders(), fetchImpl?: typeof fetch): Tool {
  return {
    name: "web_search",
    label: "Web Search",
    description: "Search the web; returns an answer or links with snippets per query.",
    parameters: {
      type: "object",
      properties: {
        queries: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 4, description: "1-4 queries, each a different angle" },
        numResults: { type: "integer", minimum: 1, maximum: 10 },
      },
      required: ["queries"],
      additionalProperties: false,
    },
    // Old calls pass `query`, a bare string, recencyFilter or domainFilter; keep what still applies.
    prepareArguments: (raw: any) => (raw && typeof raw === "object" ? { queries: [...strings(raw.query), ...strings(raw.queries)], ...(raw.numResults ? { numResults: raw.numResults } : {}) } : raw),
    async execute(_id: string, args: any, signal: AbortSignal, _update: unknown, ctx: ExtensionContext) {
      const queries = [...strings(args.query), ...strings(args.queries)].slice(0, 4);
      if (!queries.length) return text("Error: web_search needs queries", { error: "no queries" });
      const providers = chain(ctx);
      const numResults = Math.min(Math.max(Number(args.numResults) || 5, 1), 10);
      const runs = await Promise.all(queries.map(q => searchChain(q, providers, { numResults, signal, fetch: fetchImpl }).then(r => ({ q, r }), (e: Error) => ({ q, e }))));
      const sections = runs.map(x => {
        if ("e" in x) return `## ${x.q}\n\nError: ${x.e.message}`;
        const list = x.r.results.map((h, i) => `${i + 1}. [${h.title}](${h.url})${h.snippet ? `\n   ${h.snippet}` : ""}`).join("\n");
        return `## ${x.q} (via ${x.r.provider})\n\n${x.r.answer ? `${x.r.answer}\n\n### Sources\n` : ""}${list || "(no links)"}`;
      });
      const ok = runs.filter(x => "r" in x) as { q: string; r: Awaited<ReturnType<typeof searchChain>> }[];
      return text(sections.join("\n\n"), {
        queryCount: queries.length, successful: ok.length, providers: ok.map(x => x.r.provider),
        ...(ok.length ? {} : { error: "all providers failed" }),
      });
    },
  } as Tool;
}

export function fetchContentTool(deps: FetchDeps = {}): Tool {
  return {
    name: "fetch_content",
    label: "Fetch Content",
    description: "Fetch a URL as text; a GitHub repo URL is cloned locally.",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string" },
        find: { type: "string", description: "Return only paragraphs containing this" },
      },
      required: ["url"],
      additionalProperties: false,
    },
    // Old calls pass `urls` or `mode`; take the first url.
    prepareArguments: (raw: any) => (raw && typeof raw === "object" ? { url: strings(raw.url)[0] ?? strings(raw.urls)[0], ...(raw.find ? { find: raw.find } : {}) } : raw),
    async execute(_id: string, args: any, signal: AbortSignal) {
      const url = strings(args.url)[0] ?? strings(args.urls)[0];
      if (!url) return text("Error: fetch_content needs url", { error: "no url" });
      try {
        const page = await fetchPage(url, { ...deps, signal });
        let body = args.find ? findParagraphs(page.text, String(args.find)) || `No paragraph contains "${args.find}".` : page.text;
        const truncated = body.length > MAX_CHARS;
        if (truncated) body = body.slice(0, MAX_CHARS);
        const head = `# ${page.title ?? url}\n${url}${page.via === "jina" ? " (via Jina Reader)" : ""}\n\n`;
        return text(head + body + (truncated ? "\n\n_Truncated; use find to search the page._" : ""), { url, via: page.via, title: page.title, truncated });
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return text(`Error: ${message}`, { url, error: message });
      }
    },
  } as Tool;
}

export function registerWebTools(pi: Pick<ExtensionAPI, "registerTool" | "events">): void {
  const { nativeCallText } = hostServices(pi) as WebHost;
  for (const tool of [webSearchTool(searchProviders(pi)), fetchContentTool()]) {
    if (nativeCallText) tool.renderCall = (args, theme) => new Text(nativeCallText(tool.name, args, theme), 0, 0);
    pi.registerTool(withSpecialistExposure(pi, withPhiToolGuidance(tool)));
  }
}

export default function (pi: ExtensionAPI) {
  registerWebTools(pi);
}
