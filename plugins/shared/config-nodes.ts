// The building blocks of a plugin's config part (plugins/<name>/config.ts): node types, builders, check and merge.
// shared/config.ts puts the parts together. phi's own reader loads the same parts, so a node's shape here is also phi's
// (plugins/core/config-nodes.ts there; tests/shared/config.test.mjs runs both on the same files).

export type Node =
	| { t: "obj"; fields: Record<string, Node>; what?: string; complete?: boolean }
	| { t: "list"; of: Node; what: string; unique?: boolean }
	| { t: "enum"; values: readonly string[]; what: string }
	| { t: "num"; lo: number; hi: number; int?: boolean; what: string }
	| { t: "bool"; what: string }
	| { t: "str"; re: RegExp; like: string; what: string };

/** `complete`: every key must be there (else a missing one takes the default). */
export const obj = (fields: Record<string, Node>, what?: string, complete = false): Node => ({ t: "obj", fields, what, complete });
export const list = (of: Node, what: string, o: { unique?: boolean } = {}): Node => ({ t: "list", of, what, ...o });
export const oneOf = (values: readonly string[], what: string): Node => ({ t: "enum", values, what });
export const num = (lo: number, hi: number, what: string, int = false): Node => ({ t: "num", lo, hi, int, what });
export const bool = (what: string): Node => ({ t: "bool", what });
export const str = (re: RegExp, like: string, what: string): Node => ({ t: "str", re, like, what });

/** A model role's value: version "newest" = the highest of the family in Pi's catalog, or one model id. */
export interface ModelRef { provider: string; family: string; version: string }
export interface CatalogModel { provider: string; id: string }
/** What a plugin adds to config.json: top-level keys, knobs, their defaults, model roles (with their defaults), the models
 * it serves (for version "newest") and the providers that take fast mode (phi's core/fast-mode.ts reads those). */
export interface ConfigPart {
	fields?: Record<string, Node>;
	knobs?: Record<string, Node>;
	defaults?: Record<string, unknown>;
	roles?: Record<string, ModelRef>;
	catalog?: () => CatalogModel[];
	fastProviders?: Record<string, "anthropic" | "google" | "openai">;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const at = (path: string, k: string) => path ? `${path}.${k}` : k;
const bad = (path: string, why: string) => new Error(`config.json ${path || "(top)"}: ${why}`);
/** `v` as an object, or the problem with it. */
export function object(v: unknown, path: string): Obj {
	if (!isObj(v)) throw bad(path, "must be an object");
	return v;
}

function want(n: Node): string {
	switch (n.t) {
		case "obj": return "an object";
		case "list": return `a list of ${want(n.of)}${n.unique ? " without repeats" : ""}`;
		case "enum": return `one of ${n.values.join(", ")}`;
		case "num": return `${n.int ? "a whole number" : "a number"} ${n.lo}-${n.hi}`;
		case "bool": return "true or false";
		case "str": return n.like;
	}
}
function leafOk(n: Exclude<Node, { t: "obj" | "list" }>, v: unknown): boolean {
	switch (n.t) {
		case "enum": return typeof v === "string" && n.values.includes(v);
		case "num": return typeof v === "number" && Number.isFinite(v) && v >= n.lo && v <= n.hi && (!n.int || Number.isInteger(v));
		case "bool": return typeof v === "boolean";
		case "str": return typeof v === "string" && n.re.test(v);
	}
}

/** Throws `config.json <path>: <problem>` for the first bad key. */
function check(n: Node, v: unknown, path: string): void {
	if (n.t === "obj") {
		const o = object(v, path);
		for (const k of Object.keys(o)) if (!Object.hasOwn(n.fields, k)) throw bad(at(path, k), "unknown key");
		for (const [k, f] of Object.entries(n.fields)) {
			if (Object.hasOwn(o, k)) check(f, o[k], at(path, k));
			else if (n.complete) throw bad(at(path, k), "missing");
		}
	} else if (n.t === "list") {
		if (!Array.isArray(v)) throw bad(path, `must be ${want(n)}`);
		v.forEach((x, i) => check(n.of, x, `${path}[${i}]`));
		if (n.unique && new Set(v.map(x => JSON.stringify(x))).size !== v.length) throw bad(path, "has a repeat");
	} else if (!leafOk(n, v)) throw bad(path, `must be ${want(n)}`);
}

/** The keys of `v` that `fields` names, each checked. The others are another program's: neither checked nor returned. */
export function pick(fields: Record<string, Node>, v: unknown, path: string): Obj {
	const o = object(v, path), out: Obj = {};
	for (const [k, n] of Object.entries(fields)) if (Object.hasOwn(o, k)) { check(n, o[k], at(path, k)); out[k] = o[k]; }
	return out;
}

/** Defaults under the file: objects merge key by key, lists and values replace. */
export function merge(d: unknown, f: unknown): unknown {
	if (!isObj(d) || !isObj(f)) return structuredClone(f === undefined ? d : f);
	const out = structuredClone(d);
	for (const [k, v] of Object.entries(f)) out[k] = merge(d[k], v);
	return out;
}
