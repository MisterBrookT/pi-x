// Neutral roles for the agents tests (the real ones live in the Pi agent dir, not in this repo). Same shape as an external
// agents.config.ts: plain pi, a meta and a desk that append to pi's prompt with every tool, and narrow subagent roles.
export default {
	pi: {},
	meta: { prompt: "## You are a meta session\n\nYour area is this session's name ({{session}}).", promptMode: "append" },
	desk: { prompt: "## You are the desk", promptMode: "append" },
	researcher: { prompt: "You are a researcher.", tools: ["read", "bash", "web_search", "fetch_content", "finish"] },
	worker: { prompt: "You are a worker.", tools: ["read", "bash", "edit", "write", "job", "finish"], worktree: true, thinking: "low" },
	reviewer: { prompt: "You are a reviewer.", tools: ["read", "bash", "finish"], model: "inherit" },
	critic: { prompt: "You are a critic.", tools: ["read", "bash", "finish"], model: "inherit" },
	judge: { prompt: "You are a judge.", tools: ["read", "bash", "finish"], model: "inherit" },
	editor: { prompt: "You are an editor.", tools: ["read", "bash", "edit", "write", "finish"] },
};
