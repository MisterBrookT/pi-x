// The one routing decision (brook 11-13: "one switch, everything switch"; 4u 11-13: one pure function).
// decide(rule, accounts, events, now, pin) -> model + account. No file, no clock, no memory: every session that reads the
// same files gets the same answer. To change the rule, edit DEFAULT_RULE or "stages" in $PIX_HOME/model-chain.json.
export type Scope = "model" | "account";
export interface Stage { model: string; family: "claude" | "codex"; budget: number }
// budget = how many accounts this stage may use up before the next stage. It counts accounts, not spending.
export const DEFAULT_RULE: Stage[] = [
	{ model: "pix-anthropic/claude-fable-5-2", family: "claude", budget: 2 },
	{ model: "pix-anthropic/claude-opus-5-5", family: "claude", budget: 3 },
	{ model: "pix-codex/gpt-6.1-sol", family: "codex", budget: 2 },
];
/** One account as data: `usable` = enabled, signed in, not denied. `left` is % left, `readAt` when that was measured (epoch ms). */
export interface Acct { id: string; family: string; usable: boolean; left?: number; readAt?: number; resetAt?: number }
/** One reported failure. `limit` = quota or rate limit, `auth` = login refused or unreadable. `until` = when it may be over (epoch ms). */
export interface Ev { v: number; at: number; account: string; model: string; kind: "limit" | "auth"; scope: Scope; until: number }
export type Pin = Partial<Record<Stage["family"], string>>;
export interface Decision { stage: number; model: string; account: string; /** this stage's accounts, in the order to try */ accounts: string[]; /** one account per family */ lead: Pin }

export function validRule(p: unknown): p is Stage[] {
	return Array.isArray(p) && p.length > 0 && p.every(s => s && typeof s.model === "string" && /^[^/]+\/[^/]+$/.test(s.model)
		&& (s.family === "claude" || s.family === "codex") && Number.isInteger(s.budget) && s.budget >= 1 && s.budget <= 10)
		&& new Set(p.map(s => s.model)).size === p.length;
}

/**
 * Failures that still count. Down is immediate; up needs proof, never the clock alone: a limit of a usable account is
 * over only when a usage reading taken after `until` shows quota. Two failures can get no such proof and end at `until`:
 * a login failure (usage cannot be read without a login; the next request tries it once more), and a failure of an
 * account that is gone or switched off (so it never holds a budget slot for ever).
 */
export function live(events: Ev[], accounts: Acct[], now: number): Ev[] {
	const by = new Map(accounts.map(a => [a.id, a])), last = new Map<string, Ev>();
	for (const e of events) {
		const k = `${e.account}\n${e.scope === "account" ? "" : e.model}`, was = last.get(k);
		if (!was || e.at >= was.at) last.set(k, e);
	}
	return [...last.values()].filter(e => {
		const a = by.get(e.account);
		if (!a?.usable || e.kind === "auth") return now < e.until;
		return !(now >= e.until && (a.left ?? 0) > 0 && (a.readAt ?? 0) >= e.until);
	});
}

/** The accounts a stage may still use, best first: highest band of % left, then the order of accounts.json. */
function pool(stage: Stage, accounts: Acct[], failed: Ev[], pin: Pin, band: number): Acct[] {
	const out = (id: string) => failed.some(e => e.account === id && (e.scope === "account" || e.model === stage.model));
	const spent = new Set(failed.filter(e => e.model === stage.model).map(e => e.account)).size;
	const b = (a: Acct) => a.left === undefined ? -1 : Math.floor(a.left / band), want = pin[stage.family];
	return accounts.filter(a => a.family === stage.family && a.usable && a.left !== 0 && !out(a.id) && (!want || a.id === want))
		.map((a, i) => [a, i] as const).sort((x, y) => b(y[0]) - b(x[0]) || x[1] - y[1]).map(x => x[0]).slice(0, Math.max(0, stage.budget - spent));
}

/** The first stage with an account left, or undefined when every stage is used up (the caller stops visibly). */
export function decide(rule: Stage[], accounts: Acct[], events: Ev[], now: number, pin: Pin = {}, band = 25): Decision | undefined {
	const failed = live(events, accounts, now), pools = rule.map(s => pool(s, accounts, failed, pin, band));
	const stage = pools.findIndex(p => p.length > 0);
	if (stage < 0) return undefined;
	const lead: Pin = {};
	for (const [i, s] of rule.entries()) if (i >= stage && pools[i]!.length && !lead[s.family]) lead[s.family] = pools[i]![0]!.id;
	return { stage, model: rule[stage]!.model, account: pools[stage]![0]!.id, accounts: pools[stage]!.map(a => a.id), lead };
}
