/**
 * Autonomy ("preferences"): how much may happen on a loop without brook.
 *   do       4u or the owner does it and reports after
 *   prepare  does the work, puts the result on the card, waits for OK
 *   discuss  asks brook before any work
 * Each new loop gets a level (4u guesses; the safety floor applies). brook 11-10: "remove autonomy rules" — no
 * stored rules any more; he sets a loop's or line's level by tapping its chip.
 */
import { AUTONOMY, isAutonomy, type Autonomy } from "./proactive-lines.ts";
export { AUTONOMY, isAutonomy, type Autonomy };

/** Money, public posts, credentials, new contacts: never "do", whatever the guess or rule. Routine replies in an existing chat are allowed (brook, 2026-10-28). */
const RISKY = /(pay|payment|transfer|invoice|refund|purchase|buy|subscri|\$\d|¥|付款|转账|报销|购买|充值|post to|publish|发布|password|credential|token|api key|login|2fa|密码|验证码|登录|new contact|add friend|加好友|新联系人)/i;
export const risky = (text: string) => RISKY.test(text);

/**
 * The level a loop gets: 4u's guess, else discuss. Risky loops are capped at prepare.
 */
export function levelFor(loop: { title: string; why?: string; action?: string; line?: string; source?: string; people?: string[] }, guess: Autonomy | undefined): { level: Autonomy; why: string } {
	const text = [loop.title, loop.why, loop.action].filter(Boolean).join(" ");
	let level: Autonomy = guess ?? "discuss", why = guess ? "4u's guess" : "default";
	if (level === "do" && risky(text)) { level = "prepare"; why += "; capped (money/outbound/credentials/new contact)"; }
	return { level, why };
}

