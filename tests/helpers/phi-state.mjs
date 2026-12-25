// brook 11-20: "Hand-edited -> one config file. Everything code writes -> SQLite db." Tests read Phi state the new way:
// accounts list and knobs from ~/.phi/config.json; records from phi.db kv. Names are the old file names.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const KV = { "accounts-usage.json": "accounts-usage", "accounts-health.json": "accounts-health", "session-accounts.json": "session-accounts", "route.json": "route", "mac-controls.json": "mac-controls" };
export const config = home => { try { return JSON.parse(readFileSync(join(home, "config.json"), "utf8")); } catch { return {}; } };
export function kv(home, key) {
	const p = join(home, "phi.db"); if (!existsSync(p)) return undefined;
	const d = new DatabaseSync(p, { readOnly: true });
	try { const r = d.prepare("SELECT value FROM kv WHERE key=?").get(key); return r ? JSON.parse(r.value) : undefined; } finally { d.close(); }
}
/** What used to be ~/.phi/<name>: "accounts.json" -> {accounts, ...}, "knobs.json" -> knobs, others -> the kv value. */
export function phiState(home, name) {
	if (name === "accounts.json") { const { knobs: _k, ...rest } = config(home); return rest; }
	if (name === "knobs.json") return config(home).knobs;
	return kv(home, KV[name] ?? name);
}
/** Set what used to be ~/.phi/<name> (accounts-usage.json, ...) in phi.db kv, the way the code writes it. */
export function seed(home, name, value) {
	const d = new DatabaseSync(join(home, "phi.db"));
	try {
		d.exec("PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS kv(key TEXT PRIMARY KEY, value TEXT, updated INTEGER)");
		d.prepare("INSERT INTO kv(key,value,updated) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated=excluded.updated").run(KV[name] ?? name, JSON.stringify(value), Date.now());
	} finally { d.close(); }
}
