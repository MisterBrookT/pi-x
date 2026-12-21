// brook 12-19: the repos /health dev shows. No imports, so plain Pi has the defaults; config.ts (the Phi config part) re-exports them.
// Slugs found from the local checkouts' git remotes on 12-19; mlinfra redirects to example/mlinfra, finbench's
// checkout has no remote and its repo is example/finbench.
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
