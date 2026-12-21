// Account plugin: model routing (chain.ts) and per-turn token usage (turns.ts), one Pi extension. Runs in plain Pi on its own
// files (native-store.ts); under the Phi app, host.ts adds phi.db, the state log, the hub's sign-in and the accounts page.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import chain from "./chain.ts";
import turns from "./turns.ts";
import defaultGuard from "./default-guard.ts";
import { accountReport, accountTable, tableRows } from "./account-table.ts";
import { accountHost, bindAccountHost, readAccounts } from "./store.ts";

const MSG = "phi-account";
/** pi-extensions' question "which Codex login is active?": generate_image and others run `codex` with it. */
export const CODEX_HOME_QUERY = "pi-extensions:codex-home:query";

type AccountCommandOptions = { refresh?: () => Promise<string>; cached?: () => string };

function accountTableCached(): string {
	return accountTable(tableRows());
}

export default function account(pi: ExtensionAPI, options: AccountCommandOptions = {}) {
	bindAccountHost(pi);
	chain(pi);
	turns(pi);
	defaultGuard(pi);
	// Accounts on the phone page (usage, which account each session last ran on): Phi's hub only.
	accountHost().registerHub?.();
	// The active Codex home: the first enabled Codex account with its own dir. Absent = the caller uses CODEX_HOME or the CLI default.
	pi.events?.on?.(CODEX_HOME_QUERY, (bag: unknown) => {
		try { (bag as { home?: string }).home = readAccounts().find(x => x.provider === "codex" && x.dir && !x.disabled)?.dir; } catch { /* a bad config: no answer, the caller falls back */ }
	});
	// /account: every login, its state, % left per window and when its login ends (brook 11-27). Shown, never sent to the model.
	const send = (text: string) => pi.sendMessage({ customType: MSG, content: text, display: true, details: { text } }, { triggerTurn: false });
	const refresh = options.refresh ?? accountReport;
	pi.registerCommand?.("account", { description: "Accounts: state, 5h/7d % left and resets, login end dates, sign-in commands", handler: async () => {
		const cached = options.cached?.() ?? accountTableCached();
		send(`${cached}\n\nChecking accounts…`);
		void Promise.resolve().then(() => refresh()).then(send).catch((e: any) => send(`account report failed: ${e?.message ?? e}`));
	} });
	pi.on("context", (event: any) => {
		const kept = event.messages.filter((m: any) => m?.customType !== MSG);
		return kept.length === event.messages.length ? undefined : { messages: kept };
	});
}
