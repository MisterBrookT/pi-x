// /account: one plain table of every managed login (Claude and Codex). Metadata only, never tokens.
import { agyPlan, agyUsage, readAgyUsage } from "./agy.ts";
import { ageText, agyBinary, agySignedIn, codexDirProblem, inventory, planOf, loginCommand, loginEmail, loginRefused, loginState, ready, refreshUsage, usage, wrongLogin, type Account, type Usage } from "./accounts.ts";

export interface TableRow { id: string; problem?: string; email?: string; provider: "claude" | "codex" | "google"; state: "ok" | "signedOut" | "disabled" | "wrongLogin"; expected?: string; plan?: string; configDir?: string; dir?: string; usage: Usage; loginEndsAt?: number }

const STATE = { ok: "ok", signedOut: "signed out", disabled: "disabled", wrongLogin: "wrong login" } as const;

/** The rows from the account data: state, last readings, and when each Claude login ends. */
export function tableRows(now = Date.now()): TableRow[] {
	const u = usage();
	return inventory().map((a: Account): TableRow => {
		const provider = a.provider === "codex" ? "codex" : "claude";
		const login = provider === "claude" ? loginState(a, now) : { ended: false };
		const wrong = a.disabled ? undefined : wrongLogin(a);
		const state = a.disabled ? "disabled" : !ready(a) || loginRefused(a) ? "signedOut" : wrong !== undefined ? "wrongLogin" : "ok";
		const email = loginEmail(a), p = planOf(a);
		return { id: a.id, ...problemOf(a), ...(email ? { email } : {}), ...(p ? { plan: p } : {}), ...(wrong !== undefined ? { expected: a.email } : {}), provider, state, ...(a.configDir ? { configDir: a.configDir } : {}), ...(a.dir ? { dir: a.dir } : {}), usage: u[a.id] ?? {}, ...(login.loginEndsAt ? { loginEndsAt: login.loginEndsAt } : {}) };
	}).concat(googleRow());
}
/** brook 12-19 (codex guard): a Codex account in the shared ~/.codex, or holding another account's login. */
function problemOf(a: Account): { problem?: string } {
	const problem = a.disabled ? undefined : codexDirProblem(a);
	return problem ? { problem } : {};
}
/** brook 12-19: Google (agy) is a row of /account too, with its plan and its Gemini quota. */
function googleRow(): TableRow[] {
	if (!agyBinary()) return [];
	const p = agyPlan();
	return [{ id: "google-agy", provider: "google", state: agySignedIn() ? "ok" : "signedOut", ...(p ? { plan: p } : {}), usage: agyUsage() ?? {} }];
}

export function accountTable(rows: TableRow[], now = Date.now(), timeZone?: string): string {
	const when = (t?: string | number) => {
		if (t === undefined) return "-";
		const d = new Date(t); if (Number.isNaN(+d)) return "-";
		const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d).map(x => [x.type, x.value]));
		return `${p.month} ${p.day} ${p.hour}:${p.minute}`;
	};
	const day = (t: number) => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric" }).formatToParts(new Date(t)).map(x => [x.type, x.value])); return `${p.month} ${p.day}`; };
	const pct = (n?: number) => n === undefined ? "-" : `${Math.round(n)}%`;
	const shown = rows.filter(r => r.state !== "disabled"), name = (r: TableRow) => r.state === "wrongLogin" ? r.id : r.email ?? r.id;
	const table = [["account", "kind", "plan", "state", "5h left", "5h reset", "7d left", "7d reset", "login ends"]];
	for (const r of shown) {
		const out = r.state !== "ok", u = r.usage;
		const ends = out || !r.loginEndsAt ? "-" : `${day(r.loginEndsAt)} (${r.loginEndsAt <= now ? "ended" : `${Math.floor((r.loginEndsAt - now) / 86400_000)}d`})`;
		// brook 12-19: a reading older than its window is not current: "-" with its age, never the old numbers.
		const age = u.checkedAt !== undefined ? now - u.checkedAt : 0, old = (win: number, v?: number) => v !== undefined && age >= win;
		const left = (win: number, v?: number) => old(win, v) ? `- (${ageText(age)} old)` : pct(v), reset = (win: number, v: number | undefined, t?: string) => old(win, v) ? "-" : when(t);
		table.push([name(r), r.provider, r.plan ?? "-", STATE[r.state], out ? "-" : left(5 * 3600_000, u.fiveHourLeft), out ? "-" : reset(5 * 3600_000, u.fiveHourLeft, u.fiveHourResetsAt), out ? "-" : left(7 * 86400_000, u.sevenDayLeft), out ? "-" : reset(7 * 86400_000, u.sevenDayLeft, u.sevenDayResetsAt), ends]);
	}
	const w = table[0].map((_, i) => Math.max(...table.map(r => r[i].length)));
	const lines = table.map(r => r.map((c, i) => c.padEnd(w[i])).join("  ").trimEnd());
	const where = shown.filter(r => r.problem).map(r => `${r.id}: ${r.problem}`);
	const wrong = shown.filter(r => r.state === "wrongLogin").map(r => `${r.id}: signed in as ${r.email ?? "unknown"}, expected ${r.expected}. Not used until signed in as ${r.expected}.`);
	const signIn = shown.filter(r => r.state === "signedOut" || r.state === "wrongLogin" || r.problem).map(r => `Sign in ${name(r)}: ${loginCommand(r)}`);
	return [...lines, ...(where.length || wrong.length ? ["", ...where, ...wrong] : []), ...(signIn.length ? ["", ...signIn] : [])].join("\n");
}

/** Refresh stale Claude readings (stored tokens only, like `accounts-cli usage`), then render. */
export async function accountReport(signal?: AbortSignal): Promise<string> {
	const bin = agyBinary();
	await Promise.all([refreshUsage({ signal }).catch(() => []), bin && agySignedIn() ? readAgyUsage(bin) : undefined]);
	return accountTable(tableRows());
}
