// brook 12-19: the health plugin's config part, `knobs.dev.repos`: the repos /health dev shows (name and GitHub slug).
import { list, obj, str, type ConfigPart } from "../core/config-nodes.ts";

import { DEV_REPOS } from "./dev-repos.ts";
export { DEV_REPOS, type DevRepo } from "./dev-repos.ts";

export const config: ConfigPart = {
	knobs: {
		dev: obj({
			repos: list(obj({
				name: str(/^[\w.-]{1,40}$/, "name", "the short name shown (and /health <name>)"),
				slug: str(/^[\w.-]+\/[\w.-]+$/, "owner/repo", "the GitHub repo"),
			}, "a repo", true), "the repos /health dev shows, in order"),
			issueRepo: str(/^[\w.-]+\/[\w.-]+$/, "owner/repo", "the repo the nightly's failure issues go to; unset = no issues (use a private repo: they carry test logs)"),
		}),
	},
	defaults: { knobs: { dev: { repos: DEV_REPOS } } },
};
