// brook 12-19: sign-in on the hub's tmux (phi#87), from the Mac or the phone. The hub creates `signin-<id>` on phi-hub running
// the official login in its device/no-browser form; a terminal attaches, the phone reads the pane (URL, one-time code, tail)
// and types into it. After the login, one real call checks the account end to end; the row shows the result.
// Records: phi.db kv "account-check" = { [id]: { signinAt?, at?, ok?, reason? } }. Never a token: the tail is redacted.
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { quietly } from "../shared/stale.ts";
import { kvGet, kvSet } from "./store.ts";
import { ensureTmuxServer, PHI_TMUX } from "../core/launch.ts"; // Phi-only: signin.ts is the hub service's (hub.ts), never loaded by plain Pi
import { tmuxServer } from "../shared/tmux-server.ts";
import { agyBinary, inventory, noteAgyLogin, leftFromCodexUsage, ownCodexDir, pinCodexEmail, recordUsage, refreshUsage, signinScript, signinSession, wrongLogin, type Account, type AccountRow } from "./accounts.ts";

export interface Check { at: number; ok: boolean; reason?: string; state?: "wrongLogin" }
interface Record_ { signinAt?: number; at?: number; ok?: boolean; reason?: string; state?: "wrongLogin" }
const KEY = "account-check";
const all = (): Record<string, Record_> => kvGet<Record<string, Record_>>(KEY, {});
const put = (id: string, r: Record_) => kvSet(KEY, { ...all(), [id]: { ...all()[id], ...r } });

/** How the hub talks to tmux and checks a login; tests pass their own. */
export interface SigninDeps {
	tmux?: (args: string[]) => Promise<{ code: number; out: string }>;
	ensure?: (socket: string) => Promise<void>;
	check?: (id: string) => Promise<Omit<Check, "at">>;
	now?: () => number;
}
const runTmux = (args: string[]) => new Promise<{ code: number; out: string }>(ok => execFile("tmux", args, { env: { ...process.env, SHELL: "/bin/sh" }, timeout: 10_000 }, quietly((e, out) => {
	const code: unknown = e?.code; ok({ code: !e ? 0 : typeof code === "number" ? code : 1, out: String(out ?? "") });
})));
/** How a terminal views a sign-in session: attach only (phi#87: only the hub creates sessions on its server). */
const signinAttach = (id: string) => `tmux ${tmuxServer().join(" ")} attach -t =${signinSession(id)}`;
const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
/** brook 12-19 (phi#87: the hub owns Phi's tmux): the row's Sign in line, run by the page as a terminal tab command. It asks
 * the hub to create (or reuse) the login session (POST /api/accounts/signin), then attaches. Under sh: the hub's terminal
 * runs commands with brook's login shell, fish, which has no ${X:-default}. */
export function hubSignInCommand(a: { id: string }): string {
	const ask = `curl -sf -X POST -H "authorization: Bearer $(cat ~/.pi/agent/phi-remote/token)" -H content-type:application/json -d ${shellQuote(JSON.stringify({ id: a.id }))} http://127.0.0.1:\${PHI_REMOTE_PORT:-8787}/api/accounts/signin >/dev/null`;
	return `sh -c ${shellQuote(`${ask} && exec ${signinAttach(a.id)} || { echo "The hub could not start the sign-in."; read x; }`)}`;
}
const T = (d: SigninDeps) => d.tmux ?? runTmux;
const target = (id: string) => `=${signinSession(id)}:`; // a pane target: "=name" alone names no pane for capture-pane
const account = (id: string): (Account | { id: string; provider: "google" }) | undefined => id === "google-agy" ? (agyBinary() ? { id, provider: "google" } : undefined) : inventory().find(x => x.id === id);

/** Create (or reuse) the login session; a second click or a second device sees the same login. */
export async function startSignin(id: string, deps: SigninDeps = {}): Promise<{ attach: string; session: string; created: boolean } | undefined> {
	let a = account(id);
	if (!a) return undefined;
	if (a.provider === "codex") a = ownCodexDir(a as Account);
	const tmux = T(deps), name = signinSession(id);
	await (deps.ensure ?? ensureTmuxServer)(PHI_TMUX);
	const running = (await tmux([...tmuxServer(), "has-session", "-t", `=${name}`])).code === 0;
	if (!running) {
		if ((await tmux([...tmuxServer(), "-f", "/dev/null", "new-session", "-d", "-s", name, "-c", homedir(), signinScript(a)])).code !== 0) throw new Error("tmux new-session failed");
		put(id, { signinAt: (deps.now ?? Date.now)() });
	}
	return { attach: signinAttach(id), session: name, created: !running };
}

/** The end marker signinScript prints once the login command has exited. */
const DONE = "Done. This tab can close.";
/** Anything token-like: long base64/hex runs, Anthropic/OpenAI key shapes, JWTs. */
const redact = (s: string) => s.replace(/\b(sk-ant-|sk-)[\w-]+/g, "[redacted]").replace(/eyJ[\w-]+\.[\w-]+\.[\w-]*/g, "[redacted]").replace(/[A-Za-z0-9_\-+/=]{32,}/g, "[redacted]");
/** What the phone needs from the pane: the first https URL, a device/user code if printed, the last 15 lines (redacted). */
function parsePane(text: string): { url?: string; code?: string; done: boolean; tail: string[] } {
	const lines = text.split("\n").map(l => l.trimEnd()), url = /https:\/\/[^\s"'<>]+/.exec(text)?.[0];
	let code: string | undefined;
	const at = lines.findIndex(l => /(one-time|device|user|verification) code|enter (this|the) code/i.test(l));
	if (at >= 0) code = (/\b([A-Z0-9]{4,}(?:-[A-Z0-9]{4,})+)\b/.exec(lines[at]!)?.[1]) ?? lines.slice(at + 1).map(l => l.trim()).find(l => /^[A-Z0-9]{4,10}(-[A-Z0-9]{4,10})*$/.test(l));
	code ??= /\b([A-Z0-9]{4}-[A-Z0-9]{4,5})\b/.exec(text)?.[1];
	const shown = lines.filter(l => l.trim());
	return { ...(url ? { url } : {}), ...(code ? { code } : {}), done: text.includes(DONE), tail: shown.slice(-15).map(redact) };
}

/** GET /api/accounts/signin/<id>: whether the login session runs, what it shows, and the check after it. */
export async function signinStatus(id: string, deps: SigninDeps = {}): Promise<{ running: boolean; done: boolean; url?: string; code?: string; tail: string[]; check?: Check } | undefined> {
	if (!account(id)) return undefined;
	const r = await T(deps)([...tmuxServer(), "capture-pane", "-p", "-J", "-t", target(id)]);
	const pane = r.code === 0 ? parsePane(r.out) : { done: false, tail: [] as string[] };
	if (r.code !== 0 || pane.done) await checkIfPending(id, deps);
	const c = all()[id];
	return { running: r.code === 0, ...pane, ...(c?.at !== undefined ? { check: { at: c.at, ok: !!c.ok, ...(c.reason ? { reason: c.reason } : {}), ...(c.state ? { state: c.state } : {}) } } : {}) };
}

/** POST /api/accounts/signin/<id>/input {text}: type one line into the login (a pasted code), then Enter. */
export async function signinInput(id: string, text: unknown, deps: SigninDeps = {}): Promise<{ status: number; body: unknown }> {
	if (!account(id)) return { status: 404, body: { error: "Unknown account" } };
	if (typeof text !== "string" || !text || Buffer.byteLength(text) > 4096 || /[\r\n]/.test(text)) return { status: 400, body: { error: "One line of text, at most 4 KB" } };
	const tmux = T(deps);
	if ((await tmux([...tmuxServer(), "send-keys", "-t", target(id), "-l", text])).code !== 0) return { status: 404, body: { error: "No sign-in is running for this account" } };
	await tmux([...tmuxServer(), "send-keys", "-t", target(id), "Enter"]);
	return { status: 200, body: { sent: true } };
}

const inflight = new Map<string, Promise<void>>();
/** After a login (its session ended, or the pane shows the end marker), one real call checks the account; once per login. */
function checkIfPending(id: string, deps: SigninDeps = {}): Promise<void> {
	const c = all()[id];
	if (!c?.signinAt || (c.at ?? 0) >= c.signinAt) return Promise.resolve();
	let p = inflight.get(id);
	if (!p) {
		p = (async () => {
			let r: Omit<Check, "at">;
			try { r = await (deps.check ?? checkAccount)(id); } catch (e) { r = { ok: false, reason: String((e as Error)?.message ?? e).slice(0, 200) }; }
			if (r.ok) try { pinCodexEmail(id); } catch { /* config unreadable: the pin waits for the next check */ }
			put(id, { at: (deps.now ?? Date.now)(), ok: r.ok, state: r.state, ...(r.ok ? { reason: undefined } : { reason: r.reason }) });
		})().finally(() => inflight.delete(id));
		inflight.set(id, p);
	}
	return p;
}

/** GET /api/accounts: start the check of any login that finished and was not checked yet (rows show it on the next read). */
export async function checkFinished(deps: SigninDeps = {}): Promise<void> {
	for (const [id, c] of Object.entries(all())) {
		if (!c.signinAt || (c.at ?? 0) >= c.signinAt || inflight.has(id)) continue;
		const r = await T(deps)([...tmuxServer(), "capture-pane", "-p", "-J", "-t", target(id)]);
		if (r.code !== 0 || r.out.includes(DONE)) checkIfPending(id, deps).catch(() => {});
	}
}

/** One real call per account: the usage reading the poll makes (Claude, Codex), or `agy login --status` for Google. */
async function checkAccount(id: string): Promise<Omit<Check, "at">> {
	const a = account(id);
	if (!a) return { ok: false, reason: "unknown account" };
	if (a.provider === "google") return new Promise(ok => execFile(agyBinary() ?? "agy", ["login", "--status"], { timeout: 20_000 }, quietly(e => { if (!e?.killed) noteAgyLogin(!e); ok(e ? { ok: false, reason: e.killed ? "agy login --status timed out" : "agy says signed out" } : { ok: true }); })));
	const acc = a as Account, wrong = wrongLogin(acc);
	if (wrong !== undefined) return { ok: false, state: "wrongLogin", reason: `signed in as ${wrong || "an unreadable account"}, expected ${acc.email}` };
	const { usageFetch } = await import("./hub.ts"), get = usageFetch(), signal = AbortSignal.timeout(60_000);
	if (acc.provider === "codex") {
		const { codexToken, accountIdOf } = await import("../phi-codex/codex-auth.ts");
		const token = await codexToken(acc.dir!, { signal, fetch: get, ...(acc.email ? { expect: { email: acc.email } } : {}) });
		const res = await get("https://chatgpt.com/backend-api/wham/usage", { headers: { authorization: `Bearer ${token}`, "chatgpt-account-id": accountIdOf(token) ?? "", "user-agent": "phi-codex" }, signal });
		if (!res.ok) return { ok: false, reason: `usage call answered HTTP ${res.status}` };
		recordUsage(acc.id, leftFromCodexUsage(await res.json() as Parameters<typeof leftFromCodexUsage>[0]));
		return { ok: true };
	}
	const { readClaudeToken } = await import("../phi-anthropic/claude-auth.ts");
	const [r] = await refreshUsage({ only: [acc.id], minAgeMs: 0, fetch: get, signal, token: x => readClaudeToken(x.configDir) });
	return r?.status === "updated" ? { ok: true } : { ok: false, reason: r?.error ?? "no usage reading" };
}

/** When this account's last sign-in check passed, if it did. */
export const checkPassedAt = (id: string): number | undefined => { const c = all()[id]; return c?.ok && c.at !== undefined ? c.at : undefined; };
/** The row after a sign-in: its check, and while no check passed since the login, the reason and the Sign in line. */
export function withCheck(r: AccountRow, signIn: (id: string) => string): AccountRow {
	const c = all()[r.id];
	if (!c) return r;
	const checked = c.at !== undefined ? { check: { ok: !!c.ok, at: c.at, ...(c.reason ? { reason: c.reason } : {}) } } : {};
	const problem = signinProblem(c);
	return problem ? { ...r, ...checked, problem: r.problem ? `${r.problem}; ${problem}` : problem, signIn: r.signIn ?? signIn(r.id) } : { ...r, ...checked };
}
/** Why the last sign-in is not done yet: unfinished, or its check failed. Undefined once a check passed after it. */
function signinProblem(c: Record_): string | undefined {
	const since = c.signinAt ?? 0, at = c.at ?? -1;
	if (at >= since && c.ok) return undefined;
	if (!c.signinAt && c.at === undefined) return undefined;
	return at >= since ? `check failed: ${c.reason ?? "unknown"}` : "sign-in not finished";
}

/** brook 12-19 (acme-3: its login had expired, the row said "stale" with no Sign in): the usage poll's login failures,
 * phi.db kv "account-poll" = { [id]: { at, error } }, cleared by the next good reading. Network errors are not login errors. */
const POLL = "account-poll";
const LOGIN_ERROR = /login expired|no login|login ended|signed out|HTTP 40[13]\b|credentials? (unavailable|malformed)|refresh failed|remains expired|invalid_grant/i;
export function notePoll(results: { id: string; status: string; error?: string }[], now = Date.now()): void {
	const was = kvGet<Record<string, { at: number; error: string }>>(POLL, {}), next = { ...was };
	for (const r of results) {
		if (r.status === "updated") delete next[r.id];
		else if (r.status === "failed" && r.error && LOGIN_ERROR.test(r.error)) next[r.id] = { at: was[r.id]?.at ?? now, error: r.error.slice(0, 120) };
	}
	if (JSON.stringify(next) !== JSON.stringify(was)) kvSet(POLL, next);
}
/** "login expired <date>" when the poll's last word on this account was a login failure newer than its last reading. */
export function pollRefused(id: string, observedAt = 0): string | undefined {
	const f = kvGet<Record<string, { at: number; error: string }>>(POLL, {})[id];
	if (!f || f.at <= observedAt) return undefined;
	// The reason in brackets only when it says more than "login expired" (12-19 phone shot: "login expired ... (login expired)").
	return `login expired ${new Date(f.at).toISOString().slice(0, 16).replace("T", " ")}${/^login expired$/i.test(f.error.trim()) ? "" : ` (${f.error})`}`;
}
