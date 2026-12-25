// Dead code check (scripts/checks.mjs knip; tests/knip-baseline.json only shrinks).
export default {
	"entry": [
		"plugins/*/index.ts",
		"plugins/*/{hub,config,web}.ts",
		"scripts/**/*.{mjs,ts}",
		"tests/**/*.{mjs,ts}",
		"plugins/*/host.ts"
	],
	"project": [
		"plugins/**/*.{ts,mjs,js}",
		"scripts/**/*.{mjs,ts}"
	],
	"ignoreBinaries": [
		"sips",
		"codex",
		"vm_stat"
	],
	"ignoreDependencies": [
		"eslint",
		"typescript-eslint",
		"typescript-native"
	]
};
