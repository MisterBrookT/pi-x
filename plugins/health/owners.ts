// Who gets each repo's issues and each health alert: ~/.phi/config/owners.json, the user's own list (this repo is public and names
// no session). Example, with made-up names:
//   { "lead": "main", "repos": { "app": "app-dev" }, "checks": { "disk": "ops" }, "skip": ["question"], "atOnce": 1 }
// `repos`: the names in knobs.dev.repos. `checks`: runner.ts check ids; one that is not listed is not sent. `lead`: everything else.
// No list, or one that cannot be read: nothing is sent to anyone, and /health says so in red.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { phiHome } from "../shared/phi-home.ts";

export interface Owners { lead: string; repos: Record<string, string>; checks: Record<string, string>; skip: string[]; atOnce: number }
class NoOwners extends Error {}

const name = (v: unknown, where: string): string => { if (typeof v !== "string" || !v.trim()) throw new NoOwners(`owners.json: ${where} must be a session name`); return v.trim(); };
function names(v: unknown, where: string): Record<string, string> {
	if (v === undefined) return {};
	if (!v || typeof v !== "object" || Array.isArray(v)) throw new NoOwners(`owners.json: ${where} must be an object`);
	return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, name(x, `${where}.${k}`)]));
}

/** The list, or a NoOwners error that says what is wrong with it. */
export function readOwners(file = join(phiHome(), "config/owners.json")): Owners {
	let raw: unknown;
	try { raw = JSON.parse(readFileSync(file, "utf8")); }
	catch (e) { throw new NoOwners((e as NodeJS.ErrnoException).code === "ENOENT" ? "owners.json is missing" : `owners.json cannot be read (${(e as Error).message.split("\n")[0]})`); }
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new NoOwners("owners.json must be an object");
	const o = raw as Record<string, unknown>, skip = o.skip ?? [], atOnce = o.atOnce ?? 1;
	if (!Array.isArray(skip) || skip.some(x => typeof x !== "string")) throw new NoOwners("owners.json: skip must be a list of labels");
	if (!Number.isInteger(atOnce) || (atOnce as number) < 1) throw new NoOwners("owners.json: atOnce must be a whole number from 1");
	return { lead: name(o.lead, "lead"), repos: names(o.repos, "repos"), checks: names(o.checks, "checks"), skip: skip as string[], atOnce: atOnce as number };
}

const own = (map: Record<string, string>, key: string) => Object.hasOwn(map, key) ? map[key] : undefined;
export const repoOwner = (o: Owners, repo: string | undefined): string => (repo && own(o.repos, repo)) ?? o.lead;
export const checkOwner = (o: Owners, check: string): string | undefined => own(o.checks, check);

/** The summary's red line when the list cannot be used. */
export function ownersProblem(read: () => Owners = readOwners): string | undefined {
	try { read(); return undefined; } catch (e) { return `health alerts and nightly tasks go to nobody: ${(e as Error).message}`; }
}
