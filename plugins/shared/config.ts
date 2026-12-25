// ~/.phi/config.json, the one file a person edits. phi and pi-x share it, each with its own reader: pi-x owns `accounts`,
// `routing`, `models`, `foryou`, `agents` and its plugins' knobs; phi owns `remote`, `release`, `inspector` and the knobs `ui`,
// `page` and `reload`. Each checks only its own keys and keeps the rest on a write (tests/shared/config.test.mjs runs both on
// one file).
// Strict for our keys: an unknown key inside one, a wrong value or unreadable JSON is refused with the problem named, never read as "no
// accounts". A key left out takes the default. The keys and defaults live in each plugin's config.ts, listed here.
// Code writes the file only through writeAccounts. Its text is compared on every read, so a hand edit applies at once.
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { config as account } from "../account/config.ts";
import type { RoutingSpec } from "../account/routing-spec.ts";
import type { AccountEntry } from "../account/store.ts";
import { config as agents } from "../agents/config.ts";
import { config as foryou } from "../foryou/config.ts";
import type { ForyouSettings } from "../foryou/defaults.ts";
import { config as health } from "../health/config.ts";
import type { DevRepo } from "../health/dev-repos.ts";
import type { HealthKnobs } from "../health/rules.ts";
import { config as job } from "../job/config.ts";
import type { JobKnobs } from "../job/defaults.ts";
import { config as phiAnthropic } from "../phi-anthropic/config.ts";
import { config as phiCodex } from "../phi-codex/config.ts";
import { config as session } from "../session/config.ts";
import { config as subagents } from "../subagents/config.ts";
import type { SubagentKnobs } from "../subagents/defaults.ts";
import { config as update, type UpdateKnobs } from "../update/config.ts";
import { merge, obj, object, pick, str, type ConfigPart, type ModelRef, type Node } from "./config-nodes.ts";
import { phiHome } from "./phi-home.ts";

interface Config {
	knobs: {
		health: HealthKnobs;
		dev: { repos: DevRepo[]; issueRepo?: string };
		jobs: JobKnobs;
		session: { folderExceptions: { cwd: string; lead: string }[] };
		subagents: SubagentKnobs;
		update: UpdateKnobs;
	};
	models: Record<string, ModelRef>;
	accounts: AccountEntry[];
	routing: RoutingSpec;
	foryou: ForyouSettings;
	agents: { workflows: boolean };
}

/** Every plugin's config part. */
export const configParts: readonly ConfigPart[] = [account, agents, foryou, health, job, phiAnthropic, phiCodex, session, subagents, update];

const model = (role: string) => obj({
	provider: str(/^[a-z][a-z0-9-]*$/, "provider name", "the Pi provider that serves it"),
	family: str(/^[a-z]+$/, "family", "the model family (opus, sonnet, haiku, sol, luna, ...)"),
	version: str(/^(newest|[a-z0-9][a-z0-9.-]*)$/, "\"newest\" or a model id", "\"newest\" = the highest version of the family in Pi's catalog, or one model id"),
}, `the model for ${role}`, true);
const ROLES: Record<string, ModelRef> = Object.assign({}, ...configParts.map(p => p.roles));
const KNOBS: Record<string, Node> = Object.assign({}, ...configParts.map(p => p.knobs));
const MODELS: Record<string, Node> = Object.fromEntries(Object.keys(ROLES).map(r => [r, model(r)]));
const FIELDS: Record<string, Node> = Object.assign({}, ...configParts.map(p => p.fields));

/** The keys pi-x owns, checked. Anything else at the top, in `knobs` or in `models` is phi's or a plugin's that is not installed. */
function own(raw: unknown): Record<string, unknown> {
	const { knobs, models } = object(raw, "");
	return { ...(knobs === undefined ? {} : { knobs: pick(KNOBS, knobs, "knobs") }), ...(models === undefined ? {} : { models: pick(MODELS, models, "models") }), ...pick(FIELDS, raw, "") };
}
const DEFAULTS = own(configParts.reduce<unknown>((d, p) => merge(d, p.defaults), { models: ROLES })) as unknown as Config;
/** The defaults (a copy). */
export const configDefaults = (): Config => structuredClone(DEFAULTS);

/** A raw config object, our keys checked and merged over the defaults. Throws naming the first bad key. */
export function parseConfig(raw: unknown): Config {
	const c = merge(DEFAULTS, own(raw)) as Config;
	c.accounts = c.accounts.map((a, i) => {
		if (!a.id) throw new Error(`config.json accounts[${i}].id: missing`);
		return { ...a, label: a.label ?? a.id };
	});
	return c;
}

const configPath = (h: string) => join(h, "config.json");
type Loaded = { path: string; text?: string; file: Record<string, unknown>; config?: Config; error?: string };
let cache: Loaded | undefined;
/** The last config that loaded, per path: a typo made while a session runs keeps it (the health check names the problem). */
const lastGood = new Map<string, Config>();

/** The file's text; undefined when there is none. A link to a missing file is an error. */
function readText(path: string): string | undefined {
	try { return readFileSync(path, "utf8"); }
	catch (e) {
		const { code, message } = e as NodeJS.ErrnoException;
		if (code === "ENOENT" && !lstatSync(path, { throwIfNoEntry: false })) return undefined;
		throw new Error(`${path}: ${code ?? message}`);
	}
}
function parseText(path: string, text = "{}"): Record<string, unknown> {
	try { return JSON.parse(text) as Record<string, unknown>; } catch { throw new Error(`${path} is not valid JSON`); }
}
function load(h: string): Loaded {
	const path = configPath(h);
	let text: string | undefined, file: Record<string, unknown> = {};
	try {
		text = readText(path);
		if (cache?.path === path && cache.text === text && (cache.config || text !== undefined)) return cache;
		file = parseText(path, text);
		const config = parseConfig(file);
		lastGood.set(path, config);
		cache = { path, text, file, config };
	} catch (e) { cache = { path, text, file, error: (e as Error).message }; }
	return cache;
}

/** The config, typed and complete. A file that is unreadable or has a bad key throws, unless this process already loaded a
 * good one (then that one holds until the file is fixed; configProblem() names the problem). */
export function readConfig(h = phiHome()): Config {
	const c = load(h), config = c.config ?? lastGood.get(c.path);
	if (!config) throw new Error(c.error);
	return config;
}
/** The plugins' knobs, or the defaults when the file does not load: a typo in it never stops a session (configProblem names it). */
export const readKnobs = (): Config["knobs"] => { try { return readConfig().knobs; } catch { return configDefaults().knobs; } };
/** The problem with our keys in config.json, or undefined when they load. */
export const configProblem = (h = phiHome()): string | undefined => load(h).error;

/** The one code write: a new account list (checked first), every other key as the file has it. */
export function writeAccounts(accounts: AccountEntry[], h = phiHome()): void {
	const c = load(h);
	if (c.error) throw new Error(`${c.error}; fix it, nothing was changed`);
	const next = { ...c.file, accounts };
	parseConfig(next);
	const path = configPath(h);
	mkdirSync(dirname(path), { recursive: true });
	// A linked config.json stays a link: its target is replaced.
	const target = lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ? realpathSync(path) : path;
	const tmp = `${target}.${process.pid}.${randomUUID()}.tmp`;
	try { writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { mode: 0o600, flag: "wx" }); renameSync(tmp, target); }
	finally { rmSync(tmp, { force: true }); }
}
