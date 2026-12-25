// Pi 1.12 bug (earendil-works/pi#8810, open): each provider an extension registers starts a login check nobody waits for. When
// one of those starts after the check Pi does wait for, that one's result is dropped, and Pi picks the model with no login known:
// `pi --model gpt-6.2-sol` was refused in about 1 of 16 starts. Here a check that was overtaken ends only when the newest has.
// Remove this file when Pi has the fix.
import { ModelRuntime } from "@earendil-works/pi-coding-agent";

type Check = (this: object, ...a: unknown[]) => Promise<void>;
const ORIG = Symbol.for("pix.loginChecks.orig");

/** Runs when the extension loads, before Pi registers its providers. Another shape of Pi is left as it is. */
export function waitForNewestCheck(proto = ModelRuntime?.prototype as unknown as Record<PropertyKey, unknown> | undefined): void {
	const orig = (proto?.[ORIG] ?? proto?.queueAvailabilityRefresh) as Check | undefined;
	if (!proto || typeof orig !== "function") return;
	proto[ORIG] = orig;
	const newest = new WeakMap<object, Promise<void>>();
	proto.queueAvailabilityRefresh = async function (this: object, ...a: unknown[]) {
		let mine = orig.apply(this, a);
		newest.set(this, mine);
		await mine;
		for (let last = newest.get(this); last && last !== mine; last = newest.get(this)) { mine = last; await last; }
	} satisfies Check;
}
