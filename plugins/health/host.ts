// Phi-only: loaded by the Phi host (never by plain Pi), which hands it to the health plugin on `phi:host:health`.
// phi.db (kv, log), the config knobs, the health runner with its alert routing, builds, outages, usage counts.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readConfig } from "../core/config.ts";
import { releaseStatus } from "../../scripts/release-status.ts";
import { dropDisplayOnly } from "../core/display-only.ts";
import { kvGet, kvSet, logAdd } from "../shared/phidb.ts";
import { watchSlashCommands } from "../core/usage.ts";
import { recordPrOwner } from "./builds.ts";
import { phiParts, localBlockers } from "./phi-parts.ts";
import { healthRun } from "./runner.ts";
import { scanOutages } from "./outages.ts";
import { startUsage } from "./usage-store.ts";
import type { HealthHost } from "./index.ts";
import type { HealthKnobs } from "./rules.ts";

async function outageTick() {
	const { logRead } = await import("../shared/phidb.ts");
	type Row = { id?: string; session?: string; fields?: Row; [key: string]: unknown };
	const rows = logRead<Row | undefined>("session", Date.now() - 24 * 60 * 60_000).reduce((m, r) => {
		const d: Row = r.data ?? {}, fields = d.fields ?? d, id = fields.id ?? d.id ?? d.session;
		if (id) m.set(id, { ...(m.get(id) ?? {}), id, ...fields });
		return m;
	}, new Map<string, Record<string, unknown>>());
	await scanOutages({ sessions: [...rows.values()] as import("./outages.ts").SessionHealth[], notify: async a => {
		const { makeNotify } = await import("./builds.ts");
		await makeNotify((await import("../chat/alert.ts")).deliverAlert, async () => ({ name: "tools", lead: undefined }))(a);
	} });
}

export const host = (_pi: Pick<ExtensionAPI, "events">): HealthHost => ({
	knobs: () => (readConfig().knobs as unknown as { health: HealthKnobs }).health,
	// brook 11-19: the warning shows once per clock hour across all sessions; the last warned hour is phi.db kv "health-warned-hour".
	warned: { last: () => String(kvGet("health-warned-hour", "") ?? ""), mark: hour => kvSet("health-warned-hour", hour) },
	log: entry => logAdd("health", { at: new Date().toISOString(), ...entry }),
	parts: phiParts,
	blockers: localBlockers,
	release: releaseStatus,
	startUsage,
	run: () => { void healthRun().catch(() => {}); void import("./builds.ts").then(b => b.buildsRun()).catch(() => {}); void outageTick().catch(() => {}); },
	watchSlashCommands: (pi, ctx) => watchSlashCommands(pi, ctx),
	dropDisplayOnly,
	recordPrOwner: recordPrOwner as HealthHost["recordPrOwner"],
});
