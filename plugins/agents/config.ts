// Optional role and workflow definitions come from the Pi agent directory. Only plain `pi` is built in.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { ConfigPart } from "../core/config-nodes.ts";

export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

/** One agent role. Omitted fields keep what plain pi has; a role can only narrow what an agent may do. */
export interface Role {
	/** A file (`./prompts/x.md`, relative to the config) or inline text; omitted = pi's own prompt. */
	prompt?: string;
	/** `replace` (default) swaps pi's base prompt, keeping project context, skills and tools; `append` adds to it. */
	promptMode?: "replace" | "append";
	/** Allowlist of tool names; omitted = every tool. Unknown names are ignored. */
	tools?: string[];
	skills?: string[];
	/** A model id (`claude-opus-5-5`) or `provider/id`; `inherit` or omitted = the session's model. */
	model?: string;
	thinking?: ThinkingLevel;
	maxTurns?: number;
	worktree?: boolean;
}
export type Agents = Record<string, Role>;

export type Duration = `${number}${"s" | "m" | "h" | "d"}`;
type Field = "string" | "number" | "boolean" | "string[]" | "number[]";
/** A result's shape: field -> type, `?` = optional. */
export type ResultSchema = Record<string, Field | `${Field}?`>;

/** Where a state goes: a state name, or one with a round limit (required on back-edges; `maxRounds: 3` = the edge is
 * taken at most twice, so its target runs at most 3 times; one more ends the run `partial`, or goes to `outOfRounds`
 * (brook 12-20: e.g. an ask, so brook decides) and a redo list for a fan-out. */
export type Target = string | { go: string; maxRounds?: number; outOfRounds?: string; only?: string };
/** A branch on the result: `if` names a field (truthy; `!field` = falsy; `a.b` = nested). The last one is `else`. */
export type Choice = ({ if: string; go: string } | { else: string }) & { maxRounds?: number; outOfRounds?: string; only?: string };

/** Timeouts and error handling; every agent state gets them from its own fields or the workflow's `defaults`. */
export interface Guard {
	timeout?: Duration;
	idle?: Duration;
	/** Retries for any error (timeout, idle, crashed, failed, bad_result) before `catch`. */
	retry?: number;
	catch?: Target;
}
interface Flow { next?: Target; choose?: Choice[] }
export interface AgentState extends Guard, Flow { agent: string; prompt?: string; result?: ResultSchema }
export interface FanoutState extends Guard, Flow {
	/** n workers, one per item of `over` (`field` of the last result, or `state.field`). */
	fanout: { agent: string; over: string; maxConcurrency?: number; tolerate?: number };
	prompt?: string;
	result?: ResultSchema;
}
/** brook 12-20: a deterministic check. `run` is an argv (no shell) from the workflow file; each element is a `{{...}}`
 * template rendered to exactly one argument, so goal text never becomes shell syntax. It runs in the run's cwd with
 * `timeout`; its JSON stdout (an object) is its result. A non-zero exit, a timeout or bad JSON is an error (retry, then
 * `catch`), like an agent's. */
export interface RunState extends Guard, Flow { run: string[]; result?: ResultSchema }
export interface ChooseState { choose: Choice[] }
export interface AskState { ask: string; options: Record<string, Target>; timeout: Duration; catch: Target }
export interface EndState { end: EndStatus }
export type EndStatus = "done" | "failed" | "partial";
export type State = AgentState | FanoutState | RunState | ChooseState | AskState | EndState;

export interface Workflow {
	/** One line for pickers (the palette's "Run workflow…", `/run`). */
	description?: string;
	/** Only these labels delimit named parts of a goal. */
	goalFields?: string[];
	start: string;
	states: Record<string, State>;
	defaults?: Guard;
}
export type Workflows = Record<string, Workflow>;

/** The built-in roles: plain pi only (pi's own prompt, every tool). Every other role comes from the external config. */
const BUILT_IN: Agents = { pi: {} };

/** Pi's agent dir: where the external `agents.config.ts` and `workflows.config.ts` live (`PI_CODING_AGENT_DIR`, else `~/.pi/agent`). */
export const agentDir = (): string => process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");

/** An external config file that is there and wrong; the message names the file. */
export class ConfigError extends Error { override name = "ConfigError"; }

/** Read a config file's default export. The file is imported under a URL carrying a hash of its text, so an edit shows on
 * the next call without a restart (the module cache is per URL). Anything wrong throws an Error naming the file. */
async function load<T>(file: string, text?: string): Promise<T> {
	const key = text === undefined ? "" : `?v=${createHash("sha1").update(text).digest("hex").slice(0, 12)}`;
	let mod: { default?: unknown };
	try { mod = await import(pathToFileURL(file).href + key) as { default?: unknown }; }
	catch (e) { throw new ConfigError(`${file}: ${(e as Error)?.message ?? e}`); }
	if (!mod.default || typeof mod.default !== "object" || Array.isArray(mod.default)) throw new ConfigError(`${file}: it must export default an object`);
	return mod.default as T;
}

/** An optional external config: undefined when the file is not there, a thrown Error when it is there and wrong. */
async function external<T>(file: string, check: (value: Record<string, unknown>, dir: string) => string | undefined): Promise<T | undefined> {
	let text: string;
	try { text = readFileSync(file, "utf8"); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw new ConfigError(`${file}: ${(e as Error).message}`); }
	const value = await load<Record<string, unknown>>(file, text), problem = check(value, dirname(file));
	if (problem) throw new ConfigError(`${file}: ${problem}`);
	return value as T;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const FILE_PROMPT = /^\.{0,2}\/|\.(md|txt)$/;
const THINKING = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

const strings = (v: unknown) => Array.isArray(v) && v.every(x => typeof x === "string");
/** Field name -> [is it right, what it must be]. */
const ROLE_TYPES: Record<string, [(v: unknown) => boolean, string]> = {
	prompt: [v => typeof v === "string", "a string"],
	model: [v => typeof v === "string", "a string"],
	tools: [strings, "an array of strings"],
	skills: [strings, "an array of strings"],
	promptMode: [v => v === "replace" || v === "append", "replace or append"],
	thinking: [v => THINKING.includes(v as string), `one of ${THINKING.join(", ")}`],
	maxTurns: [v => typeof v === "number" && v > 0, "a positive number"],
	worktree: [v => typeof v === "boolean", "true or false"],
};

/** The first problem in one external role, or undefined. A file prompt is made absolute (against the config) and must exist. */
function checkRole(name: string, r: unknown, dir: string): string | undefined {
	const at = `role "${name}"`;
	if (!isObj(r)) return `${at} must be an object`;
	for (const [k, v] of Object.entries(r)) {
		const t = ROLE_TYPES[k];
		if (!t) return `${at}: unknown field "${k}" (fields: ${Object.keys(ROLE_TYPES).join(", ")})`;
		if (v !== undefined && !t[0](v)) return `${at}: ${k} must be ${t[1]}`;
	}
	if (typeof r.prompt !== "string" || !FILE_PROMPT.test(r.prompt)) return undefined;
	const file = isAbsolute(r.prompt) ? r.prompt : resolve(dir, r.prompt);
	if (!existsSync(file)) return `${at}: prompt file ${file} not found`;
	r.prompt = file;
	return undefined;
}
const checkAgents = (value: Record<string, unknown>, dir: string): string | undefined =>
	Object.entries(value).map(([name, r]) => checkRole(name, r, dir)).find(Boolean);

/** The first problem in an external workflows config, or undefined. Structure is checked here; `lintWorkflow` judges the flow at run start. */
function checkWorkflows(value: Record<string, unknown>): string | undefined {
	for (const [name, w] of Object.entries(value)) {
		const at = `workflow "${name}"`;
		if (!isObj(w)) return `${at} must be an object`;
		if (typeof w.start !== "string") return `${at}: start must be a string`;
		if (w.description !== undefined && typeof w.description !== "string") return `${at}: description must be a string`;
		const fields = w.goalFields;
		if (fields !== undefined && (!Array.isArray(fields) || !fields.every(f => typeof f === "string" && /^[A-Za-z][\w-]*$/.test(f)) || new Set(fields).size !== fields.length)) {
			return `${at}: goalFields must be a list of unique field names`;
		}
		if (!isObj(w.states)) return `${at}: states must be an object`;
		for (const [s, st] of Object.entries(w.states)) if (!isObj(st)) return `${at}: state "${s}" must be an object`;
		if (w.defaults !== undefined && !isObj(w.defaults)) return `${at}: defaults must be an object`;
	}
	return undefined;
}

/** The roles: plain `pi`, then `<agent dir>/agents.config.ts` over it by name (optional; a bad file throws, naming it). */
export async function loadAgents(file = join(agentDir(), "agents.config.ts")): Promise<Agents> {
	return { ...BUILT_IN, ...await external<Agents>(file, checkAgents) };
}
/** The workflows: `<agent dir>/workflows.config.ts` (optional, none without it; a bad file throws, naming it). */
export async function loadWorkflows(file = join(agentDir(), "workflows.config.ts")): Promise<Workflows> {
	return { ...await external<Workflows>(file, checkWorkflows) };
}

/** A role's prompt text: a `.md`/`.txt` path or `./x` is read relative to the Pi agent dir (an external role's file prompt is
 * already absolute), anything else is inline. */
export function promptText(role: Role, dir = agentDir()): string | undefined {
	const p = role.prompt;
	if (!p) return undefined;
	if (!/^\.{0,2}\//.test(p) && !/\.(md|txt)$/.test(p)) return p;
	return readFileSync(isAbsolute(p) ? p : resolve(dir, p), "utf8").trim();
}

// brook 12-14: workflows are opt-in. `agents.workflows` (config.json) defaults to off; off = /run and the run tool say
// "workflows are off" and the hub starts no run machinery (no run store, no timer, no sessions).
export const config: ConfigPart = {
	// The base's obj()/bool() builders produce exactly these nodes; written out so this file needs no Phi module at run time
	// (the plugin imports it for loadAgents; only the type above is the Phi app's, and types are erased).
	fields: { agents: { t: "obj", fields: { workflows: { t: "bool", what: "workflows on: /run, the run tool and the palette's Run workflow start runs in the hub" } }, complete: false } },
	defaults: { agents: { workflows: false } },
};
