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
	// phi's files, named by the tests that need phi (scripts/needs-phi.mjs); CI's phi job runs those with phi linked in.
	"ignoreUnresolved": [
		"^(\\.\\./)+(plugins/(core|remote)|state)/",
		"^(\\.\\./)+scripts/(agents\\.mjs|doctor\\.mjs|release-status\\.ts)$",
		"^\\.\\./helpers/session-hub\\.mjs$"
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
