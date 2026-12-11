// @area models @speed commit
// 4u 11-13: providers only send and report; one table says what an answer means for the account that gave it
// (plugins/shared/route-outcome.ts). Bodies are the real ones we have seen, plus the false positives from the 11-13 audit.
import test from "node:test";
import assert from "node:assert/strict";
import { classifyClaude, classifyCodex, resetFrom } from "../../plugins/shared/route-outcome.ts";

const NOW = 1_800_000_000_000;
const j = o => JSON.stringify(o);
const ORG = j({ type: "error", error: { type: "permission_error", message: "OAuth authentication is currently not allowed for this organization.", details: { error_code: "oauth_not_allowed_for_organization" } } });
// status, body, headers, options -> kind, scope/reason
const CLAUDE = [
	["200", 200, "", {}, {}, ["ok"]],
	["429 rate limit", 429, j({ type: "error", error: { type: "rate_limit_error", message: "This request would exceed your account's rate limit. Please try again later." } }), {}, {}, ["limit", "model"]],
	["429 with a bare body", 429, "model usage limit", {}, {}, ["limit", "model"]],
	["429 with a 5-hour claim: the whole account", 429, j({ error: { type: "rate_limit_error" } }), { "anthropic-ratelimit-unified-representative-claim": "five_hour" }, {}, ["limit", "account"]],
	["429 with a weekly claim: the whole account", 429, j({ error: { type: "rate_limit_error" } }), { "anthropic-ratelimit-unified-representative-claim": "seven_day" }, {}, ["limit", "account"]],
	["429 with another claim: this model only", 429, j({ error: { type: "rate_limit_error" } }), { "anthropic-ratelimit-unified-representative-claim": "seven_day_opus" }, {}, ["limit", "model"]],
	["fast-only 429 while fast was asked: retry at normal speed", 429, j({ type: "error", error: { type: "rate_limit_error", message: "Usage credits are required for fast mode." } }), {}, { fast: true }, ["fast"]],
	["fast-only 429 when fast was not asked: not a limit either", 429, j({ type: "error", error: { type: "rate_limit_error", message: "fast mode rate limit" } }), {}, {}, ["other"]],
	["speed not supported", 400, j({ type: "error", error: { type: "invalid_request_error", message: "speed fast is not supported for this model" } }), {}, { fast: true }, ["fast"]],
	["fast mode not enabled", 400, j({ type: "error", error: { type: "invalid_request_error", message: "fast mode is not enabled for this organization" } }), {}, { fast: true }, ["fast"]],
	["400 usage limit", 400, j({ type: "error", error: { type: "invalid_request_error", message: "You have reached your usage limit" } }), {}, {}, ["limit", "model"]],
	["400 usage limit as plain text", 400, "You have reached your usage limit", {}, {}, ["limit", "model"]],
	["400 credit balance", 400, j({ type: "error", error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API." } }), {}, {}, ["limit", "model"]],
	["403 with a rate_limit_error type", 403, j({ error: { type: "rate_limit_error", message: "x" } }), {}, {}, ["limit", "model"]],
	["401", 401, j({ type: "error", error: { type: "authentication_error", message: "Invalid authentication credentials" } }), {}, {}, ["auth", "unauthorized"]],
	["403 organization denies OAuth", 403, ORG, {}, {}, ["auth", "oauth_org_denied"]],
	["the same 403 on an API key request is not a login failure", 403, ORG, {}, { oauth: false }, ["other"]],
	["403 permission", 403, j({ error: { type: "permission_error", message: "no access to this model" } }), {}, {}, ["other"]],
	// Audit 11-13 bug 7: these rested every account for 30 min.
	["400 whose message only talks about a quota", 400, j({ type: "error", error: { type: "invalid_request_error", message: "messages.3: tool_use ids must be unique (see the quota and rate limit docs)" } }), {}, {}, ["other"]],
	["400 that echoes user text with 'rate limit' outside the message", 400, j({ type: "error", error: { type: "invalid_request_error", message: "prompt is too long" }, echo: "why did I hit a rate limit and a usage limit?" }), {}, {}, ["other"]],
	["403 HTML page that mentions quota", 403, "<html>" + "x".repeat(400) + " quota exceeded rate limit usage limit</html>", {}, {}, ["other"]],
	["404", 404, j({ error: { type: "not_found_error", message: "model: claude-x" } }), {}, {}, ["other"]],
	["500", 500, j({ error: { type: "api_error", message: "Internal server error" } }), {}, {}, ["other"]],
	["529 overloaded", 529, j({ error: { type: "overloaded_error", message: "Overloaded" } }), {}, {}, ["other"]],
	["529 that mentions rate limit", 529, "overloaded, rate limit exceeded", {}, {}, ["other"]],
];
for (const [name, status, body, headers, options, want] of CLAUDE) test(`Claude: ${name}`, () => {
	const o = classifyClaude(status, body, headers, { now: NOW, ...options });
	assert.deepEqual([o.kind, ...(o.kind === "limit" ? [o.scope] : o.kind === "auth" ? [o.reason] : [])], want);
	assert.deepEqual(classifyClaude(status, body, new Headers(headers), { now: NOW, ...options }), o, "plain headers and Headers read the same");
});

test("the time a limit names: the reset header (epoch seconds), else retry-after (seconds or a date), else unknown", () => {
	assert.equal(resetFrom({ "anthropic-ratelimit-unified-reset": String(NOW / 1000 + 7200), "retry-after": "5" }, NOW), NOW + 7200_000);
	assert.equal(resetFrom({ "retry-after": "90" }, NOW), NOW + 90_000);
	assert.equal(resetFrom({ "retry-after": new Date(NOW + 60_000).toUTCString() }, NOW), NOW + 60_000);
	assert.equal(resetFrom({}, NOW), undefined);
	assert.equal(resetFrom({ "retry-after": "soon" }, NOW), undefined);
	assert.equal(classifyClaude(429, "x", { "retry-after": "90" }, { now: NOW }).reset, NOW + 90_000);
	assert.equal(classifyClaude(403, ORG, {}, { now: NOW }).reset, NOW + 6 * 3600_000, "an organization denial is asked again after 6 h");
});

const CODEX = [
	["You have hit your ChatGPT usage limit (prolite plan). Try again in ~3600 min.", "limit"],
	["usage_limit_reached", "limit"],
	["Codex error: The usage limit has been reached", "limit"],
	["Rate limit exceeded: rate_limit_exceeded", "limit"],
	["usage_not_included", "limit"],
	// brook 12-05: a refused Codex login is the account's (auth): it is marked dead and the next account serves.
	["401 Unauthorized", "auth"],
	["Encountered invalidated oauth token for user, failing request", "auth"],
	["400 bad request", "other"],
	["stream disconnected before completion", "other"],
	["server_error: overloaded", "other"],
	["", "other"],
];
for (const [message, kind] of CODEX) test(`Codex: "${message.slice(0, 50)}" is ${kind}`, () => {
	const o = classifyCodex(message);
	assert.equal(o.kind, kind);
	if (o.kind === "limit") assert.equal(o.scope, "model", "a Codex limit never closes the account for another model");
});
