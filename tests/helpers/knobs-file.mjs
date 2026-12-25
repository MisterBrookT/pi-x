// Tests set knobs the way brook does: by writing "knobs" in ~/.phi/config.json (here a temp PHI_HOME), never env vars (brook 11-20).
// brook 12-06: knobs are nested ({ reload: { afterDeploy: "now" } }); setKnobs takes that object.
import { writeFileSync, utimesSync, rmSync } from "node:fs";
import { after } from "node:test";
import { tempDir } from "./temp-dir.mjs";
import { join } from "node:path";
let bump = 1;
export function tempKnobsHome() {
	if (process.env.PHI_HOME !== undefined) return process.env.PHI_HOME;
	const home = process.env.PHI_HOME = tempDir("phi-knobs-");
	after(() => { if (process.env.PHI_HOME === home) delete process.env.PHI_HOME; });
	return home;
}
/** Write config.json: `obj` = the knobs section, a string = the raw file, undefined = no file. `more` = other top-level keys. */
export function setKnobs(obj, more = {}) {
	const p = join(tempKnobsHome(), "config.json");
	if (obj === undefined) return rmSync(p, { force: true });
	writeFileSync(p, typeof obj === "string" ? obj : JSON.stringify({ knobs: obj, ...more }));
	utimesSync(p, new Date(), new Date(Date.now() + 1000 * bump++)); // a new mtime, so the cached read refreshes
}
