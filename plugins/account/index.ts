// Account plugin: model routing (chain.ts) and per-turn token usage (turns.ts), one Pi extension.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import chain from "./chain.ts";
import turns from "./turns.ts";
import defaultGuard from "./default-guard.ts";
import { accountReport, accountTable, tableRows } from "./account-table.ts";
import { registerHubPlugin } from "../core/hub-plugin.ts";
import { accountsHub, relay } from "./hub.ts";

const MSG = "phi-account";

type AccountCommandOptions = { refresh?: () => Promise<string>; cached?: () => string };

function accountTableCached(): string {
	return accountTable(tableRows());
}

export default function account(pi: ExtensionAPI, options: AccountCommandOptions = {}) {
	chain(pi);
	turns(pi);
	defaultGuard(pi);
	// Accounts on the phone page (usage, which account each session last ran on).
	registerHubPlugin("accounts", accountsHub(), relay);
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
