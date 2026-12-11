// @area tools @speed pr
// brook 11-28: "fetch_content({url, find?}): keep SSRF protection, plain fetch -> HTML to text with size cap; if blocked
// or empty, fall back to Jina Reader https://r.jina.ai/<url>. GitHub repo URLs: shallow clone and return the local path
// + README. Optional find returns only paragraphs matching the phrase." Offline: fetch and DNS are stubbed.
import assert from "node:assert/strict";
import test from "node:test";
import { assertPublic, fetchPage, findParagraphs, githubRepo, htmlToText, isPrivate } from "../../plugins/web/fetch.ts";
import { fetchContentTool } from "../../plugins/web/index.ts";

const publicDns = async () => [{ address: "93.184.216.34" }];
const long = "word ".repeat(100);

test("SSRF: private, loopback, link-local and mapped addresses are blocked; fake-IP proxy range is allowed", async () => {
	for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.1.1", "169.254.169.254", "::1", "fd00::1", "::ffff:127.0.0.1", "0.0.0.0"]) assert.ok(isPrivate(ip), ip);
	for (const ip of ["93.184.216.34", "198.18.0.5", "2606:4700::1"]) assert.ok(!isPrivate(ip), ip);
	await assert.rejects(assertPublic(new URL("http://localhost/")), /Blocked/);
	await assert.rejects(assertPublic(new URL("file:///etc/passwd")), /Only http/);
	// every DNS answer counts: one private record is enough to rebind
	await assert.rejects(assertPublic(new URL("https://evil.test/"), async () => [{ address: "1.1.1.1" }, { address: "127.0.0.1" }]), /Blocked internal address/);
});

test("SSRF: a redirect to an internal host is refused and Jina is not asked", async () => {
	const calls = [];
	const f = async (url) => { calls.push(String(url)); return new Response("", { status: 302, headers: { location: "http://169.254.169.254/latest" } }); };
	const tool = fetchContentTool({ fetch: f, lookup: publicDns });
	const r = await tool.execute("1", { url: "https://ok.test/" }, new AbortController().signal);
	assert.match(r.content[0].text, /Blocked internal address/);
	assert.deepEqual(calls, ["https://ok.test/"]);
});

test("HTML becomes text: scripts dropped, headings and links kept", () => {
	const { title, text } = htmlToText("<html><title>T</title><script>x()</script><h2>Head</h2><p>Hi <a href=\"https://a.test\">there</a></p></html>");
	assert.equal(title, "T");
	assert.match(text, /## Head/);
	assert.match(text, /Hi \[there\]\(https:\/\/a\.test\)/);
	assert.doesNotMatch(text, /x\(\)/);
});

test("a blocked (403) or empty page falls back to Jina Reader", async () => {
	for (const direct of [new Response("no", { status: 403 }), new Response("<html><body></body></html>", { headers: { "content-type": "text/html" } })]) {
		const calls = [];
		const f = async (url) => { calls.push(String(url)); return String(url).startsWith("https://r.jina.ai/") ? new Response(`Title: Page\n\nMarkdown Content:\n${long}`) : direct.clone(); };
		const page = await fetchPage("https://site.test/a", { fetch: f, lookup: publicDns });
		assert.equal(page.via, "jina");
		assert.equal(page.title, "Page");
		assert.deepEqual(calls, ["https://site.test/a", "https://r.jina.ai/https://site.test/a"]);
	}
});

test("find returns only matching paragraphs; long pages are capped", async () => {
	assert.equal(findParagraphs("alpha one\n\nbeta two\n\nAlpha three", "alpha"), "alpha one\n\nAlpha three");
	const f = async () => new Response(`<p>${"x".repeat(60_000)}</p><p>needle here</p>`, { headers: { "content-type": "text/html" } });
	const tool = fetchContentTool({ fetch: f, lookup: publicDns });
	const full = await tool.execute("1", { url: "https://big.test/" }, new AbortController().signal);
	assert.equal(full.details.truncated, true);
	const found = await tool.execute("1", tool.prepareArguments({ urls: ["https://big.test/"], find: "needle" }), new AbortController().signal);
	assert.match(found.content[0].text, /needle here/);
});

test("GitHub repo URLs are recognised for cloning; file pages are not", () => {
	assert.deepEqual(githubRepo("https://github.com/nodejs/node")?.slice(1, 3), ["nodejs", "node"]);
	assert.deepEqual(githubRepo("https://github.com/a/b.git")?.slice(1, 3), ["a", "b"]);
	assert.equal(githubRepo("https://github.com/a/b/blob/main/x.ts"), null);
	assert.ok(fetchContentTool().description.length < 80);
});
