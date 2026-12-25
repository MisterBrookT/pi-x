// pi-x's own copy of the parts it uses from phi's scripts/release-status.ts (2026-12-25): read only, phi writes these records.
import { lstatSync, readlinkSync } from "node:fs";
import { basename, join } from "node:path";
import { phiHome } from "./phi-home.ts";
import { kvGet } from "./phidb.ts";

type Candidate = { flip: string; sha: string; reason: string };

function current(home: string) {
	const link = join(home, "live");
	try {
		const stat = lstatSync(link, { bigint: true }), live = basename(readlinkSync(link));
		return { live, flip: `${live}:${stat.ino}:${stat.ctimeNs}` };
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		return { live: "", flip: "" };
	}
}

export function releaseStatus(home = phiHome()) {
	const { live, flip } = current(home);
	const row = kvGet<Candidate | null>("release-candidate", null, home);
	const watch = kvGet<{ flip: string; stability: string } | null>("release-watch", null, home);
	const pending = row?.flip === flip && row.sha !== live ? row : null;
	return { live, candidate: pending?.sha ?? "", reason: pending?.reason ?? "", stability: watch?.flip === flip ? watch.stability : "unknown" };
}
