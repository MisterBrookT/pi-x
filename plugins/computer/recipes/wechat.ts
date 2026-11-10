/**
 * WeChat 4.x recipes (screen mode: OCR + real input; WeChat has no accessibility tree).
 * Read-only (brook 11-10): wechat-find checks a contact name; nothing is typed into a chat or sent.
 */
import type { CuaApi } from "../computer-script.ts";
import { type ScreenCapture, type ScreenOperations, headerLines, nearMisses, normalizeName, pickExactResult } from "../computer-screen.ts";
import type { Recipe } from "./index.ts";

export const APP = "WeChat";

/** No exact contact, or the wrong chat is open. Nothing was sent. */
export class Refused extends Error {}

const need = (screen: ScreenOperations | undefined) => {
	if (!screen) throw new Error("WeChat recipes need screen mode (macOS).");
	return screen;
};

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

const str = (v: unknown, name: string) => {
	const s = typeof v === "string" ? v : "";
	if (!s.trim()) throw new Error(`${name} is required`);
	return s;
};

export const wechatFind: Recipe = {
	about: 'wechat-find {to}: is there a contact/group named exactly `to`? Opens nothing. → {found: true} or throws with close matches',
	async run({ cua, screen }, args) {
		await findChat(cua, need(screen), normalizeName(str(args.to, "to")));
		return { found: true };
	},
};
