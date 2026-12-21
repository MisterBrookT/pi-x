// brook 12-20 (base: "inspector is an overlay below 1000 px"): under 1000 px a fresh page never opens the inspector by
// itself, even with a saved open state (it would cover the chat). A test that needs the rows inside it (4u strip, todo,
// helpers) opens it the way brook does, after the page has loaded. At 1000 px and up this changes nothing.
export async function openInspector(page) {
	await page.waitForFunction(() => typeof ws === "object" && typeof ws.toggleInspector === "function");
	await page.evaluate(() => ws.toggleInspector(true));
}
