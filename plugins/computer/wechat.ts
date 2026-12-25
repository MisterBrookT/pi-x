/**
 * WeChat through screen mode, read-only (agents do not send WeChat).
 *
 *   node wechat.ts check                      is the WeChat screen read (OCR) working? types nothing
 *   node wechat.ts find "<chat>"              exact contact/group match? opens nothing
 *
 * Exit: 0 ok, 2 blocked (locked / no window), 3 refused (no exact match).
 */

import { createCuaRuntime } from "./computer-script.ts";
import type { CuaApi, ComputerOperations } from "./computer-api.ts";
import { type ScreenCapture, type ScreenOperations, headerLines, macScreenOperations, nearMisses, normalizeName, pickExactResult } from "./computer-screen.ts";

const APP = "WeChat";

/** No exact contact, or the wrong chat is open. Nothing was sent. */
export class Refused extends Error {}

const hasResultSections = (c: ScreenCapture) => c.lines.some((l) => /^(most used|contacts|group chats|chat history|联系人|群聊|最常使用|聊天记录)$/i.test(l.text.trim()));

/** Search for a result whose name reads exactly `chat`; opens nothing. */
export const findChat = async (cua: CuaApi, screen: ScreenOperations, chat: string) => {
	let s = await cua.observe({ app: APP, mode: "screen" });
	s = await s.act({ action: "keypress", keys: ["cmd", "f"] });
	s = await s.act({ action: "typeText", text: chat });
	await screen.sleep?.(1200);
	s = await cua.observe({ app: APP, mode: "screen" });
	let results = await screen.capture(APP);
	// ⌘F does not always focus WeChat's search (10-28: the query never appeared and every name was refused).
	// No result sections means the search box is not open: click the "Search" box in the sidebar header and type again.
	if (!hasResultSections(results)) {
		const box = headerLines(results, 80).find((l) => /^(search|搜索)$/i.test(l.text.trim()));
		if (box) {
			await screen.click(results.window.x + box.x + box.w / 2, results.window.y + box.y + box.h / 2);
			await screen.sleep?.(400);
			s = await cua.observe({ app: APP, mode: "screen" });
			s = await s.act({ action: "typeText", text: chat });
			await screen.sleep?.(1200);
			s = await cua.observe({ app: APP, mode: "screen" });
			results = await screen.capture(APP);
		}
	}
	let hit = pickExactResult(results, chat);
	// Search results can lag behind the first capture; look once more before refusing.
	if (!hit) {
		await screen.sleep?.(1200);
		results = await screen.capture(APP);
		hit = pickExactResult(results, chat);
	}
	if (!hit) {
		await screen.keys(["escape"], APP);
		const near = nearMisses(results, chat).filter((t) => !/^(search|most used|group chats|contacts|chat history)/i.test(t));
		throw new Refused(`no contact or group reads exactly '${chat}'.${near.length ? ` Close matches: ${near.map((n) => `'${n}'`).join(", ")}.` : ""} Nothing opened.`);
	}
	await screen.keys(["escape"], APP);
};


const noBackend = new Proxy({}, {
	get: () => async () => {
		throw new Error("WeChat runs in screen mode only.");
	},
}) as ComputerOperations;

/** Why a WeChat capture is not WeChat (no sidebar Search box), or "" when it looks right. */
const ocrProblem = (c: ScreenCapture): string => {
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
			const chat = normalizeName(rawChat ?? "");
			if (!chat.trim()) throw new Error("usage: find <chat>");
			await findChat(cua, screen, chat);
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
