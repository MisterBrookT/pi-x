// A finished helper hands its result to the process that started it, named by a random id that pi-subagents keeps in memory.
// A restart on the same process id (plugins/update) loses that id, while the old owner still looks alive: the result then stays
// on disk for ever (seen 2026-12-25). So the restart passes the id on. phi's own restart uses the same variable.
const KEY = Symbol.for("pi-subagents.completion-owner-id"), ENV = "PI_SUBAGENT_OWNER";
const memory = globalThis as unknown as Record<symbol, unknown>;

/** Before a restart: put the id into the next process's environment. */
export function passSubagentOwner(env: NodeJS.ProcessEnv): void {
	const id = memory[KEY];
	if (typeof id === "string" && id) env[ENV] = `${process.pid}:${id}`;
}

/** After a restart, before pi-subagents first asks for its id. A child process inherits the variable but has another pid.
 *  -> whether this process took over from one that restarted. */
export function takeSubagentOwner(env: NodeJS.ProcessEnv = process.env): boolean {
	const [, pid, id] = /^(\d+):(.+)$/.exec(env[ENV] ?? "") ?? [];
	delete env[ENV];
	if (!id || Number(pid) !== process.pid) return false;
	memory[KEY] ??= id;
	return true;
}
