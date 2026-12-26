// Where the shared Phi data lives: PHI_HOME, else ~/.phi (tests get a temp HOME and PHI_HOME from tests/helpers/hermetic.mjs).
import { realpathSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join, resolve } from "node:path";

// tools 2026-12-26 (as phi #372): `node --test <file>` without the preload read and wrote the real home. A file's own import of the
// preload is too late: its other imports have read the home by then. NODE_TEST_CONTEXT is set by node in every test process.
function notReal(path: string, real: string): string {
	if (process.env.NODE_TEST_CONTEXT && canonical(path) === canonical(join(userInfo().homedir, real))) throw new Error(`a test may not use the real ~/${real}: run it with node --import ./tests/helpers/hermetic.mjs --test <file>`);
	return path;
}

const phiPath = (env: NodeJS.ProcessEnv): string => env.PHI_HOME || join(homedir(), ".phi");
export const phiHome = (env: NodeJS.ProcessEnv = process.env): string => notReal(phiPath(env), ".phi");
/** ~/.phi and ~/.pi/agent of the user, whatever PHI_HOME and PI_CODING_AGENT_DIR say. */
export const userPhi = (home = homedir()): string => notReal(join(home, ".phi"), ".phi");
export const userAgent = (home = homedir()): string => notReal(join(home, ".pi/agent"), ".pi/agent");
/** pi-x's own folder (versions, jobs): PIX_HOME, else ~/.pix. */
export const pixHome = (env: NodeJS.ProcessEnv = process.env): string => notReal(env.PIX_HOME || join(homedir(), ".pix"), ".pix");
/** Pi's agent folder: PI_CODING_AGENT_DIR, else ~/.pi/agent. */
export const agentHome = (env: NodeJS.ProcessEnv = process.env, home = homedir()): string => notReal(env.PI_CODING_AGENT_DIR || join(home, ".pi/agent"), ".pi/agent");

function canonical(path: string): string {
	try { return realpathSync(path); } catch { return resolve(path); }
}

/** Pass an env role only for a new claim, never a saved role or an explicit /session command. */
export function homeRefusal(envRole?: string, target?: string): string | undefined {
	const check = process.env.PHI_CHECK === "1";
	const nested = envRole?.trim() === "desk" && process.env.PI_SESSION_ID?.trim();
	if (!check && !nested) return;
	const real = canonical(join(userInfo().homedir, ".phi"));
	if (canonical(phiPath(process.env)) !== real && (!target || canonical(target) !== real)) return;
	return check ? "PHI_CHECK=1 refuses shared state in the real ~/.phi; use tests/helpers/check-home.mjs"
		: "Nested PHI_AGENT=desk refused in the real ~/.phi; use /session desk explicitly";
}
