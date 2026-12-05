// brook 12-05: a dead ChatGPT login raises one 4u item with its re-login command (key account:<id>); raising again
// while it is open changes nothing, and the account working again closes it.
import { homedir } from "node:os";
import { closeByKey, insertItem, openItems } from "./db.ts";

const tilde = (p: string) => p.startsWith(homedir()) ? `~${p.slice(homedir().length)}` : p;
export function deadAlert(id: string, dead: boolean, dir?: string, home?: string): void {
	const key = `account:${id}`;
	if (!dead) { closeByKey(key, `check passed ${new Date().toISOString()}: account works again`, dir); return; }
	if (openItems(dir).some(i => i.source_key === key)) return;
	const cmd = `CODEX_HOME=${home ? tilde(home) : `~/.codex-${id}`} codex login --device-auth`;
	insertItem({ title: `ChatGPT account ${id} is signed out (token refused); sign in again: ${cmd}`, source: "pix accounts", sourceKey: key, who: "pix" }, dir);
}
