// brook 12-13 (docs/agents.md, build step 1): the types of agents.config.ts and workflows.config.ts, the define helpers,
// and the loaders.
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { bool, obj, type ConfigPart } from "../core/config-nodes.ts";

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
	start: string;
	states: Record<string, State>;
	defaults?: Guard;
}
export type Workflows = Record<string, Workflow>;

export const defineAgents = <T extends Agents>(agents: T): T => agents;
export const defineWorkflows = <T extends Workflows>(workflows: T): T => workflows;

/** The repo's own config files (the package root). */
export const CONFIG_DIR = resolve(dirname(new URL(import.meta.url).pathname), "../..");

async function load<T>(file: string): Promise<T> {
	const mod = await import(pathToFileURL(file).href) as { default: T };
	return mod.default;
}
export const loadAgents = (file = resolve(CONFIG_DIR, "agents.config.ts")): Promise<Agents> => load<Agents>(file);
export const loadWorkflows = (file = resolve(CONFIG_DIR, "workflows.config.ts")): Promise<Workflows> => load<Workflows>(file);

/** A role's prompt text: a `.md`/`.txt` path or `./x` is read relative to the config dir, anything else is inline. */
export function promptText(role: Role, dir = CONFIG_DIR): string | undefined {
	const p = role.prompt;
	if (!p) return undefined;
	if (!/^\.{0,2}\//.test(p) && !/\.(md|txt)$/.test(p)) return p;
	return readFileSync(isAbsolute(p) ? p : resolve(dir, p), "utf8").trim();
}

// brook 12-14: workflows are opt-in. `agents.workflows` (config.json) defaults to off; off = /run and the run tool say
// "workflows are off" and the hub starts no run machinery (no run store, no timer, no sessions).
export const config: ConfigPart = {
	fields: { agents: obj({ workflows: bool("workflows on: /run, the run tool and the palette's Run workflow start runs in the hub") }) },
	defaults: { agents: { workflows: false } },
};
