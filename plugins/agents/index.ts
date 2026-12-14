// brook 12-13 (docs/agents.md, build step 1): the `agents` extension. A session started with PHI_AGENT=<role> takes that
// role from agents.config.ts at session start; `/agent <role>` switches a running session (`/agent` lists, `/agent pi`
// goes back to plain pi). A role sets the prompt (replace or append), the tool allowlist, the model and the thinking level.
// With no PHI_AGENT and no /agent, nothing changes. Account, sandbox and approvals are never touched (a role only narrows).
// brook 12-14: `/session <role>` is the same as `/agent <role>` (`/session meta` makes this an area's meta session,
// `/session pi` plain again); a bare `/session` stays pi's own session info. A prompt's `{{session}}` is the session name.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Agents, Role } from "./config.ts";
import { loadAgents, promptText } from "./config.ts";
import { registerRun, type Hub } from "./run.ts";

const ENTRY = "phi-agent";

interface Applied { name: string; role: Role; prompt?: string; allTools?: string[] }

/** The model a role names (`id` or `provider/id`), from the session's registry; undefined = keep the session's. */
function findModel(ctx: ExtensionContext, id: string | undefined) {
	if (!id || id === "inherit") return undefined;
	const all = ctx.modelRegistry.getAll(), slash = id.indexOf("/");
	if (slash > 0) return ctx.modelRegistry.find(id.slice(0, slash), id.slice(slash + 1));
	return all.find(m => m.id === id && m.provider === ctx.model?.provider) ?? all.find(m => m.id === id);
}

export default function agents(pi: ExtensionAPI, load: () => Promise<Agents> = () => loadAgents(), run?: { hub?: Hub; on?: () => boolean }) {
	let current: Applied | undefined;
	// Workflows (run.ts): `finish` in a subagent, `/run` and the inactive `run` tool; first, so a role's allowlist sees them.
	registerRun(pi, run?.hub, run?.on);

	const apply = async (name: string, ctx: ExtensionContext): Promise<string | undefined> => {
		const roles = await load(), role = roles[name];
		if (!role) return `no role "${name}" (roles: ${Object.keys(roles).join(", ")})`;
		const allTools = current?.allTools ?? pi.getActiveTools();
		pi.setActiveTools(role.tools ? allTools.filter(t => role.tools!.includes(t)).concat(role.tools.filter(t => !allTools.includes(t))) : allTools);
		const model = findModel(ctx, role.model);
		if (role.model && role.model !== "inherit" && !model) ctx.ui.notify(`agent ${name}: model ${role.model} not found; keeping ${ctx.model?.id ?? "the session's"}`, "warning");
		if (model && !(await pi.setModel(model))) ctx.ui.notify(`agent ${name}: no auth for ${role.model}; keeping ${ctx.model?.id ?? "the session's"}`, "warning");
		if (role.thinking) pi.setThinkingLevel(role.thinking);
		current = { name, role, prompt: promptText(role), allTools };
		return undefined;
	};

	// PHI_AGENT is read once and removed, so a pi started from this session's bash is plain pi unless told otherwise;
	// the role is kept as a session entry, so /reload and resume keep it.
	pi.on("session_start", async (_e, ctx) => {
		const env = process.env.PHI_AGENT?.trim();
		delete process.env.PHI_AGENT;
		const saved = ctx.sessionManager.getEntries().filter(e => e.type === "custom" && e.customType === ENTRY).at(-1) as { data?: { role?: string } } | undefined;
		const name = env || saved?.data?.role;
		if (!name || name === current?.name) return;
		const err = await apply(name, ctx).catch((e: unknown) => String(e));
		if (err) return ctx.ui.notify(`PHI_AGENT: ${err}`, "error");
		if (env && env !== saved?.data?.role) pi.appendEntry(ENTRY, { role: name });
	});

	pi.on("before_agent_start", (event) => {
		const p = current?.prompt?.replace(/\{\{session\}\}/g, () => pi.getSessionName?.() || "unnamed");
		if (!p) return;
		const o = event.systemPromptOptions;
		if ((current!.role.promptMode ?? "replace") === "append") o.appendSystemPrompt = [o.appendSystemPrompt, p].filter(Boolean).join("\n\n");
		else o.customPrompt = p;
	});

	const take = async (args: string, ctx: ExtensionContext) => {
		const name = args.trim();
		if (!name) {
			const roles = Object.keys(await load());
			ctx.ui.notify(`agent: ${current?.name ?? "pi"}. Roles: ${roles.join(", ")}`, "info");
			return;
		}
		const err = await apply(name, ctx).catch((e: unknown) => String(e));
		if (err) return ctx.ui.notify(`agent: ${err}`, "error");
		pi.appendEntry(ENTRY, { role: name });
		ctx.ui.notify(`agent: now ${name}`, "info");
	};
	pi.registerCommand("agent", {
		description: "Take an agent role from agents.config.ts (/agent <role>; /agent lists them; /agent pi = plain pi; /session <role> is the same)",
		getArgumentCompletions: async (prefix: string) => Object.keys(await load()).filter(n => n.startsWith(prefix)).map(n => ({ value: n, label: n })),
		handler: take,
	});
	// `/session` is pi's own command (exact text only), so `/session <role>` comes here as input, not as a command.
	pi.on("input", async (event, ctx) => {
		const m = /^\/session\s+(\S+)\s*$/.exec(event.text ?? "");
		if (!m) return { action: "continue" as const };
		await take(m[1]!, ctx);
		return { action: "handled" as const };
	});
}
