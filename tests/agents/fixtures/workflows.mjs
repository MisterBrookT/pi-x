// Workflows for the hub flow tests: the real `build` and a one-state `quick` (one worker, retry 1, then fail).
import workflows from "../../../workflows.config.ts";

export default {
	build: workflows.build,
	quick: {
		description: "one worker",
		start: "do",
		states: { do: { agent: "worker", result: { summary: "string" }, next: "done" }, done: { end: "done" }, failed: { end: "failed" } },
		defaults: { timeout: "1h", idle: "1h", retry: 1, catch: "failed" },
	},
};
