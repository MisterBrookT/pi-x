// fetch_content: a public URL as readable text. Plain fetch first; Jina Reader when blocked or empty; GitHub repos are cloned.
import { execFile } from "node:child_process";
import { lookup } from "node:dns/promises";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const MAX_BYTES = 5 * 1024 * 1024;
export const MAX_CHARS = 40_000;
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// ---- SSRF: only http(s) to public addresses; every DNS answer and every redirect hop is checked ----
const blocked = new net.BlockList();
for (const [a, p] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.168.0.0", 16], ["224.0.0.0", 3]] as const) blocked.addSubnet(a, p, "ipv4");
for (const [a, p] of [["::", 127], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]] as const) blocked.addSubnet(a, p, "ipv6");
/** 198.18.0.0/15 is the TUN/fake-IP proxy range: public names resolve there on this Mac, so it stays allowed. */
export const isPrivate = (ip: string) => { const v = net.isIP(ip); return v === 0 || blocked.check(ip, v === 4 ? "ipv4" : "ipv6"); };

export type Lookup = (host: string) => Promise<{ address: string }[]>;
export async function assertPublic(url: URL, dns: Lookup = h => lookup(h, { all: true })): Promise<void> {
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Only http(s) URLs can be fetched");
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost")) throw new Error(`Blocked internal host: ${host}`);
  const addrs = net.isIP(host) ? [{ address: host }] : await dns(host);
  if (!addrs.length) throw new Error(`Cannot resolve ${host}`);
  for (const { address } of addrs) if (isPrivate(address)) throw new Error(`Blocked internal address for ${host}: ${address}`);
}

export interface FetchDeps { fetch?: typeof fetch; lookup?: Lookup; signal?: AbortSignal }

async function guardedFetch(raw: string, deps: FetchDeps): Promise<Response> {
  let url = new URL(raw);
  for (let hop = 0; hop < 6; hop++) {
    await assertPublic(url, deps.lookup);
    const res = await (deps.fetch ?? fetch)(url, { redirect: "manual", headers: { "User-Agent": UA, Accept: "text/html,text/plain,*/*;q=0.8" }, signal: signal(deps) });
    const to = res.headers.get("location");
    if (res.status < 300 || res.status >= 400 || !to) return res;
    url = new URL(to, url);
  }
  throw new Error("Too many redirects");
}
const signal = (d: FetchDeps) => (d.signal ? AbortSignal.any([d.signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000));

async function readCapped(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return (await res.text()).slice(0, MAX_BYTES);
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    if ((size += value.byteLength) > MAX_BYTES) { await reader.cancel(); break; }
  }
  return new TextDecoder().decode(Buffer.concat(parts));
}

export function htmlToText(html: string): { title?: string; text: string } {
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim();
  const body = (html.match(/<(article|main)\b[\s\S]*<\/\1>/i)?.[0] ?? html)
    .replace(/<(script|style|noscript|svg|nav|footer|header|form)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<a\b[^>]*href="(https?:[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, "[$2]($1)")
    .replace(/<h([1-6])\b[^>]*>/gi, (_m, n) => `\n\n${"#".repeat(Number(n))} `)
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<(br|\/p|\/div|\/h[1-6]|\/li|\/tr|p|div|tr)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'");
  const text = body.split("\n").map(l => l.replace(/[ \t]+/g, " ").trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return { title, text };
}

/** Paragraphs containing the phrase (case-insensitive). */
export function findParagraphs(text: string, phrase: string): string {
  const p = phrase.toLowerCase();
  return text.split(/\n\s*\n/).filter(x => x.toLowerCase().includes(p)).join("\n\n");
}

async function direct(url: string, deps: FetchDeps): Promise<{ title?: string; text: string }> {
  const res = await guardedFetch(url, deps);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const type = res.headers.get("content-type") ?? "";
  if (/pdf|image|audio|video|octet-stream|zip/i.test(type)) throw new Error(`unsupported ${type}`);
  const body = await readCapped(res);
  return /html|xml/i.test(type) || /^\s*</.test(body) ? htmlToText(body) : { text: body.trim() };
}

async function jina(url: string, deps: FetchDeps): Promise<{ title?: string; text: string }> {
  const res = await (deps.fetch ?? fetch)(`https://r.jina.ai/${url}`, { headers: { Accept: "text/plain", "X-Return-Format": "markdown" }, signal: signal(deps) });
  if (!res.ok) throw new Error(`Jina HTTP ${res.status}`);
  const text = (await readCapped(res)).trim();
  return { title: text.match(/^Title: (.+)/m)?.[1], text: text.replace(/^[\s\S]*?Markdown Content:\n/, "") };
}

const exec = promisify(execFile);
/** github.com/<owner>/<repo> (optionally /tree/...): a shallow clone in a temp dir. */
export const githubRepo = (url: string) => url.match(/^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?(?:$|[#?]|\/tree\/)/);

async function cloneRepo(owner: string, repo: string): Promise<{ title: string; text: string }> {
  const dir = join(mkdtempSync(join(tmpdir(), "phi-web-")), repo);
  await exec("git", ["clone", "--depth", "1", "--quiet", `https://github.com/${owner}/${repo}.git`, dir], { timeout: 120_000 });
  const readme = readdirSync(dir).find(f => /^readme(\.|$)/i.test(f));
  const files = readdirSync(dir).filter(f => f !== ".git").join("  ");
  return { title: `${owner}/${repo}`, text: `Cloned to ${dir} (read files there).\n\nTop level: ${files}\n\n${readme ? readFileSync(join(dir, readme), "utf8") : "(no README)"}` };
}

export interface Page { url: string; via: "direct" | "jina" | "git"; title?: string; text: string }

export async function fetchPage(url: string, deps: FetchDeps = {}): Promise<Page> {
  const gh = githubRepo(url);
  let got: { title?: string; text: string };
  let via: Page["via"] = "direct";
  if (gh) { got = await cloneRepo(gh[1]!, gh[2]!); via = "git"; }
  else {
    try {
      got = await direct(url, deps);
      if (got.text.length < 80) throw new Error("empty page");
    } catch (error) {
      if (/^Blocked|^Only http/.test((error as Error).message)) throw error;
      got = await jina(url, deps).catch(e => { throw new Error(`${(error as Error).message}; Jina: ${e.message}`); });
      via = "jina";
    }
  }
  return { url, via, title: got.title, text: got.text };
}
