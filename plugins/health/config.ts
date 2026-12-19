// brook 12-19: the health plugin's config part, `knobs.dev.repos`: the repos /health dev shows (name and GitHub slug).
// Slugs found from the local checkouts' git remotes on 12-19; mlinfra redirects to example/mlinfra, finbench's
// checkout has no remote and its repo is example/finbench.
import { list, obj, str, type ConfigPart } from "../core/config-nodes.ts";

export type DevRepo = { name: string; slug: string };
export const DEV_REPOS: DevRepo[] = [
	{ name: "phi", slug: "MisterBrookT/phi" },
	{ name: "phi-personal", slug: "MisterBrookT/phi-personal" },
	{ name: "hub", slug: "example/agent-config" },
	{ name: "mactools", slug: "example/mactools" },
	{ name: "kestrel", slug: "example/kestrel" },
	{ name: "mlinfra", slug: "example/mlinfra" },
	{ name: "studio", slug: "example/studio" },
	{ name: "docapp", slug: "example/docapp" },
	{ name: "finbench", slug: "example/finbench" },
];

export const config: ConfigPart = {
	knobs: {
		dev: obj({
			repos: list(obj({
				name: str(/^[\w.-]{1,40}$/, "name", "the short name shown (and /health <name>)"),
				slug: str(/^[\w.-]+\/[\w.-]+$/, "owner/repo", "the GitHub repo"),
			}, "a repo", true), "the repos /health dev shows, in order"),
		}),
	},
	defaults: { knobs: { dev: { repos: DEV_REPOS } } },
};
