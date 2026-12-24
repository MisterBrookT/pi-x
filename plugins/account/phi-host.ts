// Phi-only: the account plugin's storage on Phi's own state (phi.db, ~/.phi/config.json, the state event log, the hub's tmux).
// Never imported by the runtime in plain Pi: host.ts (answers `phi:host:account` in a Phi session) and hub.ts (the Phi hub
// service, which has no Pi) hand it to store.ts through bindAccountHost().
import { kvGet, kvSet, logAdd, logRead, writable } from "../shared/phidb.ts";
import { configProblem, configSection, readConfig, writeAccounts, type AccountEntry as PhiAccount } from "../core/config.ts";
import { phiHome } from "../shared/phi-home.ts";
import { emit, mirror, read, root, subjects } from "../../state/index.ts";
import { hubSignInCommand } from "./signin.ts";
import type { AccountEntry, AccountHost } from "./store.ts";

/** Read, change and write one phi.db record in one write transaction: other processes wait their turn (phi.db's busy timeout), so
 * none overwrites another's change. `fn` is synchronous and only computes: the write lock is held while it runs. */
function kvUpdate<T>(key: string, fallback: T, fn: (current: T) => T): T {
	const db = writable();
	db.exec("BEGIN IMMEDIATE");
	try { const next = fn(kvGet<T>(key, fallback)); kvSet(key, next); db.exec("COMMIT"); return next; }
	catch (e) { if (db.isTransaction) db.exec("ROLLBACK"); throw e; }
}

export const phiStore = (): Omit<AccountHost, "registerHub"> => ({
	home: phiHome,
	kvGet, kvSet, kvUpdate,
	logAdd, logRead: logRead as AccountHost["logRead"],
	accounts: () => readConfig().accounts as AccountEntry[],
	writeAccounts: list => writeAccounts(list as PhiAccount[]),
	configProblem,
	routing: () => configSection("routing"),
	signIn: id => hubSignInCommand({ id }),
	state: { mirror, emit, read, root, subjects },
});
