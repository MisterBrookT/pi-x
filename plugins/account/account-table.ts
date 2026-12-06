// /account: one plain table of every managed login (Claude and Codex). Metadata only, never tokens.
import { inventory, loginEmail, loginState, ready, refreshUsage, usage, wrongLogin, type Account, type Usage } from "./accounts.ts";

export interface TableRow { id: string; email?: string; provider: "claude" | "codex"; state: "ok" | "signedOut" | "disabled" | "wrongLogin"; expected?: string; configDir?: string; dir?: string; usage: Usage; loginEndsAt?: number }

const STATE = { ok: "ok", signedOut: "signed out", disabled: "disabled", wrongLogin: "wrong login" } as const;
const shellWord = (s: string) => /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;

/** The rows from the account data: state, last readings, and when each Claude login ends. */
function tableRows(now = Date.now()): TableRow[] {
	const u = usage();
	return inventory().map((a: Account) => {
		const provider = a.provider === "codex" ? "codex" : "claude";
		const login = provider === "claude" ? loginState(a, now) : { ended: false };
		const wrong = a.disabled ? undefined : wrongLogin(a);
		const state = a.disabled ? "disabled" : !ready(a) ? "signedOut" : wrong !== undefined ? "wrongLogin" : "ok";
		const email = loginEmail(a);
		return { id: a.id, ...(email ? { email } : {}), ...(wrong !== undefined ? { expected: a.email } : {}), provider, state, ...(a.configDir ? { configDir: a.configDir } : {}), ...(a.dir ? { dir: a.dir } : {}), usage: u[a.id] ?? {}, ...(login.loginEndsAt ? { loginEndsAt: login.loginEndsAt } : {}) };
	});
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
	const table = [["account", "kind", "state", "5h left", "5h reset", "7d left", "7d reset", "login ends"]];
	for (const r of shown) {
		const out = r.state !== "ok", u = r.usage;
		const ends = out || !r.loginEndsAt ? "-" : `${day(r.loginEndsAt)} (${r.loginEndsAt <= now ? "ended" : `${Math.floor((r.loginEndsAt - now) / 86400_000)}d`})`;
		table.push([name(r), r.provider, STATE[r.state], out ? "-" : pct(u.fiveHourLeft), out ? "-" : when(u.fiveHourResetsAt), out ? "-" : pct(u.sevenDayLeft), out ? "-" : when(u.sevenDayResetsAt), ends]);
	}
	const w = table[0].map((_, i) => Math.max(...table.map(r => r[i].length)));
	const lines = table.map(r => r.map((c, i) => c.padEnd(w[i])).join("  ").trimEnd());
	const wrong = shown.filter(r => r.state === "wrongLogin").map(r => `${r.id}: signed in as ${r.email ?? "unknown"}, expected ${r.expected}. Not used until signed in as ${r.expected}.`);
	const signIn = shown.filter(r => r.state === "signedOut" || r.state === "wrongLogin").map(r => r.provider === "claude"
		? `Sign in ${name(r)}: ${r.configDir ? `CLAUDE_CONFIG_DIR=${shellWord(r.configDir)} ` : ""}claude auth login`
		: `Sign in ${name(r)}: ${r.dir ? `CODEX_HOME=${shellWord(r.dir)} ` : ""}codex login`);
	return [...lines, ...(wrong.length ? ["", ...wrong] : []), ...(signIn.length ? ["", ...signIn] : [])].join("\n");
}

/** Refresh stale Claude readings (stored tokens only, like `accounts-cli usage`), then render. */
export async function accountReport(signal?: AbortSignal): Promise<string> {
	await refreshUsage({ signal }).catch(() => []);
	return accountTable(tableRows());
}
