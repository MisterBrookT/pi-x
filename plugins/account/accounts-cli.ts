#!/usr/bin/env node
// Metadata only. plugins/account never prints or stores bearer tokens, and never runs security or claude: it prints the commands for brook.
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import crypto from "node:crypto";
import { kvGet, kvSet } from "../core/pixdb.ts";
import { patchConfig, readConfigStrict } from "../core/config.ts";
import { forgetUsage, inventory, choice, setChoice, outcomes, ready, refreshUsage, lastAccountUsed, usage, type Account } from "./accounts.ts";

const USAGE = "Usage: accounts-cli list [session-id] | usage [--json] [--force] | add <id> [--label <label>] | remove <id> | disable <id> | enable <id>\n";
const ID = /^[a-z0-9][a-z0-9_-]{0,39}$/i;
const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const fail = (msg: string): never => { process.stderr.write(msg.endsWith("\n") ? msg : msg + "\n"); process.exit(2); };

// Rewrite the "accounts" list in ~/.pix/config.json keeping brook's other keys; absent: start from the built-in defaults.
type Entry = Account & Record<string, unknown>;
function loadAccounts(): { file: Record<string, unknown>; list: Entry[] } {
  const { data: file, bad } = readConfigStrict();
  if (bad) fail("config.json is not valid JSON; fix or move it, nothing was changed");
  if (file.accounts !== undefined && (!Array.isArray(file.accounts) || file.accounts.some(a => !a || typeof (a as Account).id !== "string"))) fail("config.json has a malformed accounts list; nothing was changed");
  return { file, list: (file.accounts ?? inventory()) as Entry[] };
}
const saveAccounts = (_file: Record<string, unknown>, list: Entry[]) => patchConfig(c => { c.accounts = list; });

const [command = "list", ...rest] = process.argv.slice(2);
const needId = (): string => { const id = rest[0]; if (!id || !ID.test(id)) fail(`Invalid account id ${JSON.stringify(id ?? "")}\n${USAGE}`); return id!; };
const known = (list: Entry[], id: string) => list.find(a => a.id === id) ?? fail(`No account ${id}`);

if (command === "list") {
  if (rest.length > 1) fail(USAGE);
  const session = rest[0], readings = usage();
  console.log(JSON.stringify({ route: choice(), ...(session ? { session: { lastAccountUsed: lastAccountUsed(session) ?? null } } : {}), accounts: inventory().map(a => ({ id: a.id, label: a.label, provider: a.provider ?? "claude", ready: ready(a), ...((a as { disabled?: boolean }).disabled ? { disabled: true } : {}), credentialSource: a.configDir ? "profile" : "default", usage: readings[a.id] ?? {}, lastResponse: outcomes()[a.id] })) }, null, 2));
} else if (command === "add") {
  const id = needId();
  let label = id;
  for (let i = 1; i < rest.length; i++) {
    if (rest[i] === "--label" && rest[i + 1] !== undefined && rest[i + 1] !== "") label = rest[++i];
    else fail(`Bad option ${JSON.stringify(rest[i])}\n${USAGE}`);
  }
  const { file, list } = loadAccounts();
  if (list.some(a => a.id === id)) fail(`Account ${id} exists`);
  const configDir = join(homedir(), `.claude-${id}`);
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  saveAccounts(file, [...list, { id, label, configDir }]);
  // Say plainly whether this profile already has a login, so nobody assumes it does (brook 11-04).
  const isReady = ready({ id, label, configDir });
  console.log(isReady ? `Added ${id}. Its profile already has a login (ready).` : `Added ${id}. Not logged in yet (ready=false). Log in with:\n  CLAUDE_CONFIG_DIR=${quote(configDir)} claude`);
} else if (command === "usage") {
  if (rest.some(a => a !== "--json" && a !== "--force")) fail(USAGE);
  const results = await refreshUsage(rest.includes("--force") ? { minAgeMs: 0 } : {}), readings = usage(), now = Date.now();
  const rows = inventory().filter(a => (a.provider ?? "claude") === "claude").map(a => {
    const u = readings[a.id] ?? {}, r = results.find(x => x.id === a.id);
    return { id: a.id, label: a.label, left: u.left, fiveHourReset: u.fiveHourResetsAt, sevenDayReset: u.sevenDayResetsAt, ready: ready(a), checkedAt: u.checkedAt ? new Date(u.checkedAt).toISOString() : undefined, refresh: r?.status ?? "skipped", ...(r?.error ? { error: r.error } : {}) };
  });
  if (rest.includes("--json")) console.log(JSON.stringify(rows, null, 2));
  else {
    const t = (s?: string) => s ? new Date(s).toLocaleString("en-GB", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "-";
    const table = [["id", "label", "left", "5h reset", "7d reset", "ready", "refresh"], ...rows.map(r => [r.id, r.label, r.left === undefined ? "?" : `${Math.round(r.left)}%`, t(r.fiveHourReset), t(r.sevenDayReset), String(r.ready), r.refresh + (r.error ? ` (${r.error})` : "")])];
    const w = table[0].map((_, i) => Math.max(...table.map(r => r[i].length)));
    for (const r of table) console.log(r.map((c, i) => c.padEnd(w[i])).join("  ").trimEnd());
  }
} else if (command === "remove") {
  if (rest.length !== 1) fail(USAGE);
  const id = needId();
  // Read and validate everything first so a bad file leaves all state untouched.
  const { file, list } = loadAccounts(), account = known(list, id);
  const h = kvGet<Record<string, unknown>>("accounts-health", {});
  const sessions = kvGet<Record<string, { pin?: string; active?: string }>>("session-accounts", {});
  const route = choice();
  saveAccounts(file, list.filter(a => a.id !== id));
  forgetUsage(id);
  delete h[id]; kvSet("accounts-health", h);
  for (const [s, v] of Object.entries(sessions)) {
    if (!v || typeof v !== "object") continue;
    if (v.pin !== id && v.active !== id) continue;
    if (v.pin === id) delete v.pin;
    if (v.active === id) delete v.active;
    // Drop records that only routed to this account; keep any other metadata.
    if (Object.keys(v).every(k => k === "at")) delete sessions[s];
  }
  kvSet("session-accounts", sessions);
  if (route === id) setChoice("auto");
  console.log(`Removed ${id}. Its profile was kept.`);
  if ((account.provider ?? "claude") === "claude") {
    // Claude Code's keychain item: plain for the default profile, suffixed by a hash of the resolved config dir otherwise.
    const dir = account.configDir ? resolve(account.configDir) : undefined;
    const service = dir ? `Claude Code-credentials-${crypto.createHash("sha256").update(dir).digest("hex").slice(0, 8)}` : "Claude Code-credentials";
    console.log(`To also forget its keychain login, run:\n  security delete-generic-password -s ${quote(service)}${dir ? `\nThen delete the profile yourself if you want: ${quote(dir)}` : ""}`);
  }
} else if (command === "disable" || command === "enable") {
  if (rest.length !== 1) fail(USAGE);
  const id = needId(), { file, list } = loadAccounts(); known(list, id);
  saveAccounts(file, list.map(a => { if (a.id !== id) return a; const { disabled: _, ...keep } = a; return command === "disable" ? { ...keep, disabled: true } : keep; }));
  console.log(`${command === "disable" ? "Disabled" : "Enabled"} ${id}.`);
} else fail(USAGE);
