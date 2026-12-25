// pi-subagents takes Pi's modules as peers: it must get those of the running Pi. Pi's loader gives them to files it compiles
// itself, but Node loads this package directly and found the copy in our node_modules: a whole second Pi, of another version,
// and most of Pi's start time (2026-12-26). Imported before pi-subagents; only that package's own imports are redirected.
import { registerHooks } from "node:module";
import * as agentCore from "@earendil-works/pi-agent-core";
import * as ai from "@earendil-works/pi-ai";
import * as pi from "@earendil-works/pi-coding-agent";
import * as tui from "@earendil-works/pi-tui";
import * as typebox from "typebox";
import * as compile from "typebox/compile";
import * as value from "typebox/value";

const KEY = Symbol.for("phi.subagents.host-modules"), SCHEME = "phi-host:";
const shared = globalThis as unknown as Record<symbol, Record<string, object> | undefined>;
const installed = shared[KEY] !== undefined;
const host = shared[KEY] ??= {
	"@earendil-works/pi-agent-core": agentCore, "@earendil-works/pi-ai": ai, "@earendil-works/pi-coding-agent": pi, "@earendil-works/pi-tui": tui,
	typebox, "typebox/compile": compile, "typebox/value": value,
};

if (!installed) registerHooks({
	resolve(specifier, context, next) {
		if (Object.hasOwn(host, specifier) && context.parentURL?.includes("/node_modules/pi-subagents/")) return { url: SCHEME + specifier, format: "module", shortCircuit: true };
		return next(specifier, context);
	},
	load(url, context, next) {
		if (!url.startsWith(SCHEME)) return next(url, context);
		const name = url.slice(SCHEME.length), names = Object.keys(host[name]!).filter(k => k !== "default" && /^[A-Za-z_$][\w$]*$/.test(k));
		const source = `const m = globalThis[Symbol.for("phi.subagents.host-modules")][${JSON.stringify(name)}];\n${names.map((k, i) => `const v${i} = m[${JSON.stringify(k)}]; export { v${i} as ${k} };`).join("\n")}`;
		return { format: "module", source, shortCircuit: true };
	},
});
