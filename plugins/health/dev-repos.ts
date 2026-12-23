// The repos /health dev shows by default. No imports, so plain Pi has the defaults; config.ts (the Phi config part)
// re-exports them. The user lists their own in config `knobs.dev.repos`.
export type DevRepo = { name: string; slug: string };
export const DEV_REPOS: DevRepo[] = [
	{ name: "phi", slug: "MisterBrookT/phi" },
	{ name: "pi-x", slug: "MisterBrookT/pi-x" },
];
