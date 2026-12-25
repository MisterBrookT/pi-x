// brook 12-01 (mature tools, step 2): ESLint replaces scripts/complexity.mjs, scripts/hotspots.mjs and the middot regex test.
// Existing findings are baselined in eslint-suppressions.json (`npx eslint --suppress-all`); the count only goes down
// (`npx eslint --prune-suppressions` after a fix). Checked by tests/flow-eslint.test.mjs (pre-commit + PR gate).
import tseslint from "typescript-eslint";

export const MAX_LINES = { max: 500, skipBlankLines: true, skipComments: true };

// brook 12-10: "a background timer in a plugin must never crash pi" (a proc-usage tick died on "database is locked").
// A plugin's setTimeout/setInterval callback goes through core/stale.ts quietly(), which logs and drops its errors.
// Plain sleeps (`setTimeout(r, ms)` with r/resolve/ok) cannot throw and are allowed.
const RAW_TIMER = { selector: "CallExpression[callee.name=/^set(Timeout|Interval)$/]:not([arguments.0.callee.name=/^quiet/]):not([arguments.0.name=/^(r|resolve|ok)$/])", message: "Raw timer in a plugin (brook 12-10): wrap the callback with quietly() from core/stale.ts so its errors never crash Pi." };

// brook 12-11: "no plugin error can kill pi". Pi itself catches every handler it calls (pi.on events, commands, tool
// execute, pi.events; read the installed runner.js / agent-session.js / event-bus.js). What it cannot catch is a callback
// the plugin arms itself: a listener on an emitter (child process, socket, server, process), an http server handler,
// fs.watch, and a promise kicked off with `void` and no .catch. Those go through quietly()/quiet() too.
// Listeners that cannot throw (resolve/reject/r/ok) are allowed.
const SAFE_CB = "/^(r|resolve|reject|ok|done|finish)$/";
const ARMED = [
	{ selector: `CallExpression[callee.property.name=/^(on|once|addListener|prependListener)$/][arguments.0.value=/^(exit|error|close|data|message|change|finish|end|connect|connection|request|line|spawn|disconnect|timeout|upgrade)$/]:not([arguments.1.callee.name=/^quiet/]):not([arguments.1.name=${SAFE_CB}]):not([arguments.1.body.type='BlockStatement'][arguments.1.body.body.length=0])`, message: "Raw listener in a plugin (brook 12-11): wrap the callback with quietly() from core/stale.ts so its errors never crash Pi." },
	{ selector: "CallExpression[callee.name=/^(createServer|watch)$/][arguments.length>0]:not([arguments.0.callee.name=/^quiet/]):not([arguments.1.callee.name=/^quiet/]):not([arguments.2.callee.name=/^quiet/])", message: "Raw server/watch callback in a plugin (brook 12-11): wrap it with quietly() from core/stale.ts." },
	{ selector: "CallExpression[callee.property.name=/^(createServer|watch)$/][callee.object.name=/^(http|https|net|fs|fsp)$/][arguments.length>0]:not([arguments.0.callee.name=/^quiet/]):not([arguments.1.callee.name=/^quiet/]):not([arguments.2.callee.name=/^quiet/])", message: "Raw server/watch callback in a plugin (brook 12-11): wrap it with quietly() from core/stale.ts." },
	{ selector: "CallExpression[callee.name=/^(execFile|exec)$/] > ArrowFunctionExpression.arguments:last-child, CallExpression[callee.name=/^(execFile|exec)$/] > FunctionExpression.arguments:last-child", message: "Raw execFile/exec callback in a plugin (brook 12-11): wrap it with quietly() from core/stale.ts." },
	{ selector: "UnaryExpression[operator='void'][argument.type='CallExpression']:not([argument.callee.property.name='catch']):not([argument.callee.name=/^quiet/]):not([argument.callee.object.callee.name=/^quiet/])", message: "Floating promise in a plugin (brook 12-11): `void quiet(() => work())` or add .catch, so a rejection never crashes Pi." },
];

const MIDDOT = [
	{ selector: "Literal[raw=/·/]:not([regex])", message: "No '·' separator in strings (brook 10-28): use words, commas or line breaks." },
	{ selector: "TemplateElement[value.raw=/·/]", message: "No '·' separator in strings (brook 10-28): use words, commas or line breaks." },
];

// brook 2026-12-11 (pi 1.9.1 bump kept 1.8.0): the nightly clones released packages into .packages/ in its worktree; they lint in their own repo.
// 2026-12-25: a script that listed $TMPDIR hung for over 10 minutes (about 378,000 entries). Not caught: the folder put in
// a variable first.
const TEMP_MESSAGE = "Never list the shared temp folder: it holds hundreds of thousands of entries and a listing can hang. Make your own folder with mkdtemp and list that.";
const TEMP_GLOB = String.raw`/\$\{?TMPDIR\}?[^\s"';|]*\*/`;
const TEMP_LISTING = [
	{
		selector: ["callee.name", "callee.property.name"].flatMap(callee => ["callee.name='tmpdir'", "callee.property.name='tmpdir'", "property.name='TMPDIR'"]
			.map(arg => `CallExpression[${callee}=/^(readdir|opendir|glob)(Sync)?$/][arguments.0.${arg}]`)).join(", "),
		message: TEMP_MESSAGE,
	},
	{ selector: `Literal[value=${TEMP_GLOB}], TemplateElement[value.cooked=${TEMP_GLOB}]`, message: TEMP_MESSAGE },
];

export default [
	{ ignores: ["**/node_modules/**", "plugins/remote/transports/cloudflare/worker/.wrangler/**", "**/*.d.ts", ".shots/**", ".packages/**",
		// A vendored minified bundle (its header has the rebuild command); not our code to lint or size.
		"plugins/remote/web/term/vendor/**"] },
	{
		files: ["plugins/**/*.{ts,mjs,js}", "scripts/**/*.{ts,mjs,js}", "state/**/*.{ts,mjs,js}"],
		ignores: ["**/*.test.*", "plugins/subagents/backend/**"],
		languageOptions: { parser: tseslint.parser, ecmaVersion: "latest", sourceType: "module" },
		linterOptions: { reportUnusedDisableDirectives: "off" },
		rules: {
			// brook 11-17: "we should have some measurement in phi for measuring such complexity"; ceiling per function.
			// brook 12-09 (refactor phase 3): a flat switch over a union counts once ("modified"), so exhaustive switches stay flat.
			complexity: ["error", { max: 15, variant: "modified" }],
		},
	},
	{
		// The old regex test's scope: plugins/. `raw` so an escape like "\u00B7" (an HTML entity map) is fine.
		files: ["plugins/**/*.{ts,mjs,js}"],
		ignores: ["**/*.test.*", "plugins/subagents/backend/**"],
		languageOptions: { parser: tseslint.parser },
		rules: {
			// brook 10-28 / 11-09: no middle dot '·' in user-visible strings (regex literals may strip it from input).
			"no-restricted-syntax": ["error",
				...MIDDOT, RAW_TIMER, ...ARMED,
			],
		},
	},
	{
		files: ["plugins/**/*.{ts,mjs,js}"],
		ignores: [
			"**/*.test.*", "plugins/subagents/backend/**", "plugins/**/web/**", "plugins/core/single-timer.ts",
			// Dedicated hub service and personal daemon do not load Pi extensions.
			"plugins/remote/hub/{hub-service,remote-hub}.ts", "plugins/foryou/daemon.ts",
			// Migration list: remove each path with its sweep. agy-idle #163 and groups have concurrent owners.
			"plugins/core/agy-idle.ts", "plugins/remote/hub/groups.ts",
			"plugins/account/{claude-renew,codex-renew,hub}.ts", "plugins/agents/runner.ts", "plugins/chat/chat.ts",
			"plugins/foryou/{docs-watch,hub}.ts", "plugins/health/index.ts", "plugins/job/memory.ts", "plugins/shared/subagent-spinner.ts",
		],
		rules: { "no-restricted-syntax": ["error", ...MIDDOT, RAW_TIMER, ...ARMED, {
			selector: "CallExpression[callee.name=/^(setInterval|watch)$/], CallExpression[callee.object.name=/^(fs|globalThis)$/][callee.property.name=/^(watch|setInterval)$/], CallExpression[callee.object.name=process][callee.property.name=on]",
			message: "Use core/single-timer.ts so /reload removes the previous interval, watcher or listener.",
		}] },
	},
	{
		// 2026-12-24: a test script's cleanup by socket name reached the live tmux server and stopped 14 sessions.
		files: ["tests/**/*.{ts,mjs,js}", "scripts/**/*.{ts,mjs,js}"],
		ignores: ["tests/helpers/tmux-socket.mjs", "tests/helpers/flow-tmux-guard.test.mjs"],
		languageOptions: { parser: tseslint.parser, ecmaVersion: "latest", sourceType: "module" },
		rules: { "no-restricted-syntax": ["error", {
			selector: "Literal[value=/^-L$|tmux -L|kill-server/], TemplateElement[value.raw=/tmux -L|kill-server/]",
			message: "Use testTmux() from tests/helpers/tmux-socket.mjs: a tmux server by name can be the live one.",
		}, ...TEMP_LISTING] },
	},
	{
		// Browser code (phone pages) runs no Pi: its timers cannot crash a session.
		files: ["plugins/**/web/**/*.{ts,mjs,js}"],
		rules: { "no-restricted-syntax": ["error", ...MIDDOT] },
	},
	{
		// brook 12-05: "every file at most 500 code lines" (agents can't read 8k-line files). All linted code incl.
		// packages/ and tests/; files already over sit in eslint-suppressions.json and tests/file-size-baseline.json
		// (scripts/file-size.mjs: a baselined file may not grow).
		files: ["**/*.{ts,mjs,js}"],
		languageOptions: { parser: tseslint.parser, ecmaVersion: "latest", sourceType: "module" },
		linterOptions: { reportUnusedDisableDirectives: "off" },
		rules: {
			"max-lines": ["error", MAX_LINES],
			// An import into a temp worktree or an absolute home path works on one Mac and breaks CI (#251).
			"no-restricted-imports": ["error", { patterns: [{ regex: "(^|/)(tmp|private|Users|home)/", message: "Import by a path relative to this repo, not a temp worktree or absolute path." }] }],
		},
	},
];
