// @area relay/pins @speed commit
// @passes-on-base 2026-12-27: registers phi's settings route where phi has it (phi #406); the rule is older
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { pageRoutes, sessionRoutes } from "../../../../plugins/remote/api/session-routes.ts";
import { remoteAppHtml } from "../../../../plugins/remote/web/build.ts";
import { relayAllowed } from "../../../../plugins/remote/transports/cloudflare/relay-agent.ts";
import { registerHubPlugin } from "../../../../plugins/shared/hub-plugin.ts";
import { forYouRelayAllowed } from "../../../../plugins/foryou/hub.ts";
import { relay as accountsRelayAllowed } from "../../../../plugins/account/hub.ts";
import { macControlsRelayAllowed } from "../../../../plugins/remote/mac/mac-controls.ts";
import { codeRelayAllowed } from "../../../../plugins/remote/hub/code-server.ts";
import { inspectorRelayAllowed } from "../../../../plugins/remote/hub/inspector-routes.ts";
import { groupsRelayAllowed } from "../../../../plugins/remote/hub/groups.ts";
import { relay as agentsRelayAllowed } from "../../../../plugins/agents/hub.ts";
import { relay as boardRelayAllowed } from "../../../../plugins/board/hub.ts";
import { modelRolesRelayAllowed } from "../../../../plugins/remote/hub/model-roles.ts";
import { openQuicklyRelayAllowed } from "../../../../plugins/remote/hub/open-quickly.ts"; // base 9caf3be9: the switcher's Open quickly

// The plugins register these when Pi loads them (foryou, question, phi-anthropic, remote index.ts); the hub service reads
// each plugin's hub.ts `relay` (agents).
for (const [name, rule] of [["board", boardRelayAllowed], ["open-quickly", openQuicklyRelayAllowed], ["foryou", forYouRelayAllowed], ["accounts", accountsRelayAllowed], ["mac-controls", macControlsRelayAllowed], ["inspector", inspectorRelayAllowed], ["groups", groupsRelayAllowed], ["code", codeRelayAllowed], ["agents", agentsRelayAllowed], ["model-roles", modelRolesRelayAllowed]])
	registerHubPlugin(name, () => ({}), rule);

// phi's own accounts routes. A phi without that file has none, so there is nothing to register.
const phiAccounts = new URL("../../../../plugins/remote/hub/accounts.ts", import.meta.url);
if (existsSync(phiAccounts)) registerHubPlugin("phi-accounts", () => ({}), (await import(phiAccounts.href)).accountsRelayAllowed);

// Settings > Density (phi #406): the same, a phi without that file has no such route.
const phiSettings = new URL("../../../../plugins/remote/hub/settings-routes.ts", import.meta.url);
if (existsSync(phiSettings)) registerHubPlugin("settings", () => ({}), (await import(phiSettings.href)).settingsRelayAllowed);

/** Split `src` at top-level commas/`?`/`:` (outside strings and brackets). */
function topLevel(src, seps) {
	const out = [""]; let depth = 0, q = null;
	for (let i = 0; i < src.length; i++) {
		const c = src[i];
		if (q) { out[out.length - 1] += c; if (c === "\\") out[out.length - 1] += src[++i]; else if (c === q) q = null; continue; }
		if (c === "'" || c === '"' || c === "`") { q = c; out[out.length - 1] += c; continue; }
		if ("([{".includes(c)) depth++;
		if (")]}".includes(c)) { if (!depth) break; depth--; }
		if (!depth && seps.includes(c)) { out.push(""); continue; }
		out[out.length - 1] += c;
	}
	return out;
}
/** Every api(path, opts) call in the page script, as [pathExpression, optsExpression]. */
export const apiCalls = html => [...html.matchAll(/(?<![\w.])api\(/g)].map(m => topLevel(html.slice(m.index + 4), ","));
/** A concrete path for a path expression: literals kept, each variable part filled with a valid sample id;
 * a top-level ternary gives one path per branch. */
export function samplePaths(expr) {
	const parts = topLevel(expr, "?:");
	if (parts.length > 1) return parts.slice(1).flatMap(samplePaths);
	let path = "";
	for (const piece of topLevel(expr, "+")) {
		const lit = /^\s*(['"])([^'"]*)\1\s*$/.exec(piece);
		if (lit) { path += lit[2]; continue; }
		if (/^\s*\(/.test(piece)) { path += samplePaths(piece.trim().slice(1, -1))[0]; continue; }
		path += /\/media\/$/.test(path) ? "a".repeat(64) : /\/proposal\/$/.test(path) ? "abcd1234" : "s1";
	}
	return [path.split("?")[0]];
}
// Plugin routes still use api() directly, with computed action names.
const DYNAMIC = { "/api/foryou/live/s1/s1": ["reply", "show", "drop", "restore"].map(k => `/api/foryou/live/s1/${k}`),
	"/api/foryou/s1/s1": ["act", "dismiss", "done", "restore", "card"].map(k => `/api/foryou/s1/${k}`) };

/** Only count calls in the emitted page. A route in a table need not be used by the phone. */
function phoneRoutes(html) {
	const calls = [];
	for (const [, helper, key] of html.matchAll(/\b(pageApi|sessionApi|fileApi|sessionPath|pagePath)\(\s*['"](\w+)['"]/g)) {
		const page = helper.startsWith("page"), routes = page ? pageRoutes : sessionRoutes;
		assert.ok(Object.hasOwn(routes, key), `unknown ${helper} route: ${key}`);
		const [method, shape] = routes[key];
		const path = (page ? "" : "/api/sessions") + shape.replace(/:hash/g, "a".repeat(64)).replace(/:(?:id|item)/g, "s1");
		// The relay streams events itself; the browser does not request them via the forwarded API.
		if (helper === "pagePath" && key === "getEvents") continue;
		calls.push([method, path]);
	}
	for (const [pathExpr, opts = ""] of apiCalls(html)) {
		const method = /method:\s*['"](\w+)['"]/.exec(opts)?.[1] ?? "GET";
		for (const sample of samplePaths(pathExpr)) for (const path of DYNAMIC[sample] ?? [sample])
			if (path.startsWith("/api/")) calls.push([method, path]);
	}
	return calls;
}

export function blockedRoutes(html) {
	return [...new Set(phoneRoutes(html).filter(([method, path]) => !relayAllowed(path, method)).map(([method, path]) => `${method} ${path}`))];
}

// Rule (brook 11-09): every user-visible change reaches the iPhone too: each route the phone page calls is in
// relayAllowed, so it works through the relay and not only on the Mac.
test("every api route the phone page calls passes relayAllowed", () => {
	assert.ok(phoneRoutes(remoteAppHtml).length > 50, "the scan finds the page's api calls");
	// brook 12-13: Reveal in Finder / Open in VS Code act on the Mac itself; the phone hides them (base inspector PR 3).
	assert.deepEqual(blockedRoutes(remoteAppHtml), ["POST /api/reveal"]);
});

test("the relay route scan catches a page call missing from relayAllowed", () => {
	const violation = `<script>api('/api/sessions/'+encodeURIComponent(id)+'/nope',{method:'POST'});api('/api/foryou')</script>`;
	assert.deepEqual(blockedRoutes(violation), ["POST /api/sessions/s1/nope"]);
	assert.deepEqual(blockedRoutes(`pageApi('postTmux')`), ["POST /api/tmux"]);
	assert.throws(() => blockedRoutes(`sessionApi('missing')`), /unknown sessionApi route/);
	assert.deepEqual(phoneRoutes(`sessionApi('command');fileApi('thumb');pagePath('getTheme')`), [
		["POST", "/api/sessions/s1/command"], ["GET", "/api/sessions/s1/file/thumb"], ["GET", "/api/theme"],
	]);
});
