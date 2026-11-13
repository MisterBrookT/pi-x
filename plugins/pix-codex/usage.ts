// The Codex half of the usage poll. One process runs it: the always-running hub service (remote/hub/hub-service.ts).
import { type Account, accounts, leftFromCodexUsage, recordUsage, routable, usage } from "../../packages/accountkit/index.ts";
import { accountIdOf, codexToken } from "./codex-auth.ts";

const BASE_URL = "https://chatgpt.com/backend-api";

/** Read % left for each enabled, signed-in Codex account (no model call), at most every 4 minutes per account. One failure never stops the others. */
export async function pollCodexUsage(signal: AbortSignal, deps: { accounts?: () => Account[]; token?: (home: string, signal?: AbortSignal) => Promise<string>; fetch?: typeof fetch } = {}): Promise<void> {
	for (const account of (deps.accounts ?? (() => accounts("codex").filter(a => routable(a))))()) {
		signal.throwIfAborted();
		if (Date.now() - (usage()[account.id]?.checkedAt ?? 0) < 4 * 60_000) continue;
		try {
			const token = await (deps.token ?? ((home, signal) => codexToken(home, { signal })))(account.dir!, signal);
			const res = await (deps.fetch ?? fetch)(`${BASE_URL}/wham/usage`, {
				headers: { authorization: `Bearer ${token}`, "chatgpt-account-id": accountIdOf(token) ?? "", "user-agent": "pix-codex" }, signal,
			});
			if (res.ok) recordUsage(account.id, leftFromCodexUsage(await res.json() as any));
		} catch (e) { if (signal.aborted) throw e; }
	}
}
