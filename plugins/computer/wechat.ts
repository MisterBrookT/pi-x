/**
 * WeChat through screen mode, read-only (brook 11-10: agents do not send WeChat).
 *
 *   node wechat.ts check                      is the WeChat screen read (OCR) working? types nothing
 *   node wechat.ts find "<chat>"              exact contact/group match? opens nothing
 *
 * Exit: 0 ok, 2 blocked (locked / no window), 3 refused (no exact match).
 */

import { createCuaRuntime, type ComputerOperations } from "./computer-script.ts";
import { type ScreenCapture, type ScreenOperations, macScreenOperations, normalizeName } from "./computer-screen.ts";
import { APP, Refused } from "./recipes/wechat.ts";

export { Refused };

const noBackend = new Proxy({}, {
	get: () => async () => {
		throw new Error("WeChat runs in screen mode only.");
	},
}) as ComputerOperations;

/** Why a WeChat capture is not WeChat (no sidebar Search box), or "" when it looks right. */
export const ocrProblem = (c: ScreenCapture): string => {
	if (!c.lines.length) return "OCR read nothing";
	const search = c.lines.some((l) => /^(search|搜索)$/i.test(l.text.trim()) && l.x < c.window.w * 0.45 && l.y < 80);
	return search ? "" : `no Search box in the WeChat window; OCR read: ${c.lines.slice(0, 4).map((l) => l.text).join(" / ").slice(0, 80)}`;
};

export const runWeChat = async (argv: string[], screen: ScreenOperations, out: (line: string) => void): Promise<number> => {
	const [mode, rawChat] = argv;
	const { cua } = createCuaRuntime({ operations: noBackend, screen, confirm: async () => false });
	try {
		if (mode === "check") {
			// Read-only health check: one capture, no activate, no keys. Junk OCR (the privacy-cover wallpaper read,
			// "StU/Font/eCrazU", 10-28) fails loudly instead of every exact-name search being refused.
			const shot = await screen.capture(APP);
			// WeChat behind another app draws blank: nothing to judge, and the check never pulls it to the front.
			if (!shot.lines.length) { out("[SKIP] WeChat is in the background; screen read not checked"); return 0; }
			const why = ocrProblem(shot);
			if (why) { out(`[BLOCKED] WeChat screen read is broken: ${why}`); return 2; }
			out("[OK] WeChat screen read looks right");
			return 0;
		}
		if (mode === "find") {
			await cua.recipe("wechat-find", { to: rawChat });
			out(`[FOUND] exact '${normalizeName(rawChat ?? "")}' (not opened)`);
			return 0;
		}
		out("usage: check | find <chat>");
		return 1;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		if (error instanceof Refused) {
			out(`[REFUSED] ${message}`);
			return 3;
		}
		out(`[BLOCKED] ${message}`);
		return 2;
	}
};

if (import.meta.url === `file://${process.argv[1]}`) {
	const screen = macScreenOperations();
	let previous = "";
	try {
		const { execFileSync } = await import("node:child_process");
		previous = execFileSync("osascript", ["-e", 'tell application "System Events" to get name of first process whose frontmost is true']).toString().trim();
	} catch {}
	const code = await runWeChat(process.argv.slice(2), screen, (line) => console.log(line));
	if (previous && previous !== APP) {
		const { execFileSync } = await import("node:child_process");
		try {
			execFileSync("osascript", ["-e", `tell application ${JSON.stringify(previous)} to activate`]);
		} catch {}
	}
	process.exit(code);
}
