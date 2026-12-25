// brook 2026-12-15 (code audit item 5): promise and switch mistakes need type information, which roughly doubles lint
// time, so these rules run in the PR gate only (tests/flow-eslint-typed.test.mjs, @speed pr), not in pre-commit
// `npm run check` (eslint.config.mjs). A package (phi-personal) runs the same config from its pinned base.
import tseslint from "typescript-eslint";
import base from "./eslint.config.mjs";

export const TYPED_RULES = {
	"@typescript-eslint/no-floating-promises": "error",
	"@typescript-eslint/no-misused-promises": "error",
	// A `default:` counts as exhaustive: only a switch over a union with neither all cases nor a default fails.
	"@typescript-eslint/switch-exhaustiveness-check": ["error", { considerDefaultExhaustiveForUnions: true }],
};

export default [
	...base,
	{
		files: ["plugins/**/*.ts", "scripts/**/*.ts", "state/**/*.ts"],
		ignores: ["**/*.test.*", "plugins/subagents/backend/**", "**/web/**"],
		languageOptions: { parser: tseslint.parser, parserOptions: { projectService: true, tsconfigRootDir: process.cwd() } },
		plugins: { "@typescript-eslint": tseslint.plugin },
		rules: TYPED_RULES,
	},
];
