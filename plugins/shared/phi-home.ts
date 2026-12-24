// Where the shared Phi data lives: PHI_HOME, else ~/.phi (tests get a temp HOME and PHI_HOME from tests/helpers/hermetic.mjs).
import { realpathSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join, resolve } from "node:path";

export function phiHome(env: NodeJS.ProcessEnv = process.env): string {
	if (env.PHI_HOME) return env.PHI_HOME;
	return join(homedir(), ".phi");
}

function canonical(path: string): string {
	try { return realpathSync(path); } catch { return resolve(path); }
}

/** Pass an env role only for a new claim, never a saved role or an explicit /session command. */
export function homeRefusal(envRole?: string, target?: string): string | undefined {
	const check = process.env.PHI_CHECK === "1";
	const nested = envRole?.trim() === "desk" && process.env.PI_SESSION_ID?.trim();
	if (!check && !nested) return;
	const real = canonical(join(userInfo().homedir, ".phi"));
	if (canonical(phiHome()) !== real && (!target || canonical(target) !== real)) return;
	return check ? "PHI_CHECK=1 refuses shared state in the real ~/.phi; use tests/helpers/check-home.mjs"
		: "Nested PHI_AGENT=desk refused in the real ~/.phi; use /session desk explicitly";
}
