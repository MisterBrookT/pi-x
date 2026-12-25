// Phi-only: what the Phi app adds to /health (its cache, config, usage rows and counts). Used by host.ts and hub.ts.
import { kvGet, logRead } from "../shared/phidb.ts";
import { listItems } from "../foryou/items.ts";
import { renderUsage, usageRows } from "./usage-counts.ts";
import { devRepos, readDev } from "./dev-store.ts";
import { issuesLine } from "./issue-tasks.ts";
import { ownersProblem } from "./owners.ts";
import type { HealthParts } from "./home.ts";

export const phiParts = (): HealthParts => ({ dev: readDev, repos: devRepos, procUsage: since => logRead("proc-usage", since), usage: () => renderUsage(usageRows()), owners: () => ownersProblem(), issues: () => issuesLine() });

const line = (value: unknown) => String(value ?? "").replace(/\s+/g, " ").trim();
/** The blockers /prompt-recap lists: open 4u items and the release state in phi.db. */
export function localBlockers(): string[] {
	const out = listItems().map(i => i.text);
	const fetchFails = Number(kvGet("release-fetch-fails", "0")) || 0;
	if (fetchFails) out.push(`release: git fetch failed ${fetchFails} times in a row`);
	const deploy = kvGet<{ sha?: string; tries?: number } | string>("relay-deploy-failed", "");
	if (deploy) out.push(`release: relay deploy failed${typeof deploy === "object" && deploy.sha ? ` for ${deploy.sha}` : ""}`);
	const upgrade = kvGet<{ sha?: string; why?: string } | string>("release-upgrade-broken", "");
	if (upgrade) out.push(`release: upgrade check broken${typeof upgrade === "object" && upgrade.why ? ` (${upgrade.why})` : ""}`);
	return [...new Set(out.map(line).filter(Boolean))];
}
