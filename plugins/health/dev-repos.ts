// The repos /health dev shows by default. No imports; config.ts (the config part) re-exports them. The user lists their own in config `knobs.dev.repos`.
export type DevRepo = { name: string; slug: string };
/** This repo's two names: "pix" since its rename on GitHub (2026-12-27), "pi-x" before. Config, owners.json and saved rows may say either. */
const PIX = ["pix", "pi-x"];
/** Every name of a repo, the given one first. */
export const repoNames = (name: string): string[] => PIX.includes(name) ? [name, ...PIX.filter(n => n !== name)] : [name];
export const isPix = (name: string): boolean => PIX.includes(name);
export const DEV_REPOS: DevRepo[] = [
	{ name: "phi", slug: "MisterBrookT/phi" },
	{ name: "pix", slug: "MisterBrookT/pix" },
];
