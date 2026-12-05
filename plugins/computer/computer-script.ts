/**
 * Codex-style script surface for computer use.
 *
 * The model writes one JavaScript program against a `cua` API instead of
 * emitting one tool call per UI step. Loops, branches, and extraction run
 * inside a single call; only the script's return value and its log come back.
 *
 * This module is deliberately free of any Pi or backend imports so the whole
 * contract can be tested against fake operations.
 */

import { COMMIT_KEYS, HEADER_BAND, draftVisible, firstLine, nearMisses, type ScreenCapture, lineForRef, normalizeName, pointFor, screenOutline, titleMatches } from "./computer-screen.ts";
import { BudgetExceededError, ConfirmationRequiredError, DEFAULT_BUDGET, IRREVERSIBLE, MAX_BROWSER_LAUNCHES, MUTATING, SETTLE_GRACE_MS, ScriptHaltedError, TargetMismatchError, describeOcclusion, labelForRef, type CuaApi, type CuaApiOptions, type CuaRuntime, type CuaState, type LookOptions, type ScriptEvent, type ToolResultLike, type UiAction } from "./computer-api.ts";
import { checkTarget, clearDraft, diffOutline, extractEvaluationValue, hint, outlineHasTitle, stringify, urlMatches } from "./computer-outcome.ts";
import { isAutomationProcess, parseRoots, pickRoot, type Origin, type RootRow } from "./computer-roots.ts";
import { MISSING_TARGET_RE, STALE_RE, isIrreversible, psArgs, speakCua, stateIdOf, summarizeActions, textOf } from "./computer-terms.ts";

export const createCuaRuntime = (options: CuaApiOptions): CuaRuntime => {
	const pending = new Set<Promise<unknown>>();
	/**
	 * A script that forgets an `await` leaves a backend call in flight. Once
	 * the script returns, its rejection has nobody to catch it and reaches the
	 * host as an unhandled rejection, which terminates the whole agent. Track
	 * every call so `settle()` can drain them, and neutralise the rejection
	 * here: a forgotten promise must degrade to a trace line, never a crash.
	 */
	const track = <T>(promise: Promise<T>): Promise<T> => {
		pending.add(promise);
		const done = () => pending.delete(promise);
		promise.then(done, done);
		promise.catch(() => {});
		return promise;
	};
	/**
	 * Replace every async method in place with a tracked version. Tracking the
	 * backend call alone is not enough: the promise the script drops is the one
	 * returned by `state.search(...)`, one layer above it. Rewriting in place
	 * rather than proxying keeps these objects structured-cloneable, which the
	 * host requires for anything a script returns.
	 */
	const trackMethods = <T extends object>(subject: T): T => {
		for (const key of Reflect.ownKeys(subject)) {
			const descriptor = Object.getOwnPropertyDescriptor(subject, key);
			if (!descriptor || typeof descriptor.value !== "function" || !descriptor.writable) continue;
			const original = descriptor.value as (...a: unknown[]) => unknown;
			Object.defineProperty(subject, key, {
				...descriptor,
				value: (...args: unknown[]) => {
					const result = original.apply(subject, args);
					return result instanceof Promise ? track(result) : result;
				},
			});
		}
		return subject;
	};
	const operations = trackMethods(speakCua(options.operations));
	const budget = options.budget ?? DEFAULT_BUDGET;
	const approved = options.approved ?? new Set<string>();
	const events: ScriptEvent[] = [];
	const startedAt = options.now?.() ?? Date.now();
	let calls = 0;
	let actions = 0;
	let launches = 0;

	const record = (event: ScriptEvent) => {
		events.push(event);
		options.onEvent?.(event);
	};

	const spend = (name: string, detail?: string) => {
		// Checked before every backend call, so cancelling or running out of time
		// stops the script at the next boundary instead of after all its work.
		if (options.signal?.aborted) {
			throw new ScriptHaltedError("Script was cancelled. The interface is left as-is; cua.look before acting again.");
		}
		const limit = budget.maxDurationMs;
		if (limit !== undefined && (options.now?.() ?? Date.now()) - startedAt > limit) {
			throw new ScriptHaltedError(
				`Script ran longer than ${Math.round(limit / 1000)}s and was stopped so it could not hold the pointer and keyboard. ` +
					"Do less per call: look, return what you found, and continue in the next call.",
			);
		}
		calls += 1;
		if (calls > budget.maxCalls) {
			throw new BudgetExceededError(`Script exceeded ${budget.maxCalls} backend calls. Narrow the script and run it again.`);
		}
		record({ kind: "call", name, detail });
	};

	const fullOutline = new WeakMap<CuaState, string>();
	const gate = async (summary: string) => {
		if (approved.has(summary)) return;
		if (!options.confirm) {
			throw new ConfirmationRequiredError(`Refusing an irreversible action without a confirmation gate: ${summary}`);
		}
		const ok = await options.confirm(summary);
		if (!ok) throw new ConfirmationRequiredError(`User declined: ${summary}`);
		approved.add(summary);
	};

	/**
	 * Screen-mode state for an app without an accessibility tree. Every act
	 * re-captures the window, so refs always belong to what is on screen now.
	 */
	const makeScreenState = (capture: ScreenCapture, serial: number, previousOutline?: string): CuaState => {
		const screen = options.screen;
		if (!screen) throw new Error("Screen mode is not available on this host.");
		const id = `screen:${capture.app}:${serial}`;
		const full = screenOutline(capture);
		const text = previousOutline === undefined ? full : diffOutline(previousOutline, full, id);
		const recapture = async (why: string) => {
			spend("screen_capture", why);
			return screen.capture(capture.app, capture.pid);
		};
		const unsupported = (name: string) => async () => {
			throw new Error(`${name} is not available in screen mode; read state.text (OCR lines) instead.`);
		};
		const state: CuaState = {
			id,
			text,
			look: async () => text, // replaced by withLook
			async search(query) {
				const needle = (query.text ?? "").toLowerCase();
				return full.split("\n").slice(1).filter((row) => row.toLowerCase().includes(needle)).join("\n");
			},
			expand: unsupported("expand"),
			inspect: unsupported("inspect"),
			read: unsupported("read"),
			async waitFor(condition) {
				const until = condition.until ?? "present";
				const deadline = (options.now?.() ?? Date.now()) + (condition.timeoutMs ?? 3000);
				for (;;) {
					const next = await recapture(`wait ${JSON.stringify(condition.text)}`);
					const seen = next.lines.some((line) => line.text.includes(condition.text ?? ""));
					if (seen === (until === "present")) return screenOutline(next);
					if ((options.now?.() ?? Date.now()) > deadline) throw new Error(`Timed out waiting for ${JSON.stringify(condition.text)} to be ${until}.`);
					await screen.sleep?.(400);
				}
			},
			async act(input, expect, actOptions) {
				const list = Array.isArray(input) ? input : [input];
				if (list.length === 0) throw new Error("act requires at least one action.");
				const mutations = list.filter((a) => MUTATING.has(a.action)).length;
				if (actions + mutations > budget.maxActions) {
					throw new BudgetExceededError(`Script exceeded ${budget.maxActions} UI actions. Report progress instead of continuing to act.`);
				}
				const summary = `${capture.app}: ${summarizeActions(list)}`;
				const isRisky = (a: UiAction) =>
					(a.action === "keypress" && (a.keys ?? []).some((k) => COMMIT_KEYS.test(k)) && !(a.keys ?? []).some((k) => /^(cmd|command|ctrl|control|alt|option)$/i.test(k))) ||
					((a.action === "click" || a.action === "press") && a.ref !== undefined && IRREVERSIBLE.test(lineForRef(capture, a.ref)?.text ?? ""));
				const risky = list.some(isRisky);
				// Missing target and the user's OK are settled before anything moves; the title and draft are
				// checked again right before the irreversible step, after the earlier steps in this same call.
				if (risky) {
					await checkTarget(actOptions?.target, summary, async () => undefined);
					await gate(summary);
				}
				spend("screen_act", summary);
				actions += mutations;
				record({ kind: "action", name: summary, detail: expect ? JSON.stringify(expect) : "no expect" });
				// Clicks and captures need the window in front; keys and paste go to the app's process.
				const app = screen.background ? capture.app : undefined;
				await screen.activate(capture.app, capture.pid);
				let typed = "";
				let current = capture;
				for (const action of list) {
					if (isRisky(action)) {
						await screen.activate(capture.app, capture.pid);
						current = await recapture("target check");
						const want = normalizeName(actOptions?.target?.title ?? "");
						if (actOptions?.target?.url !== undefined) throw new TargetMismatchError(`Refused: a screen-mode app has no URL; aim it with target.title. Nothing sent: ${summary}`);
						if (!titleMatches(current, want)) {
							const open = current.lines.find((l) => l.y < HEADER_BAND && l.x > current.window.w * 0.2)?.text ?? "";
							if (typed) await clearDraft(screen, app);
							throw new TargetMismatchError(`Refused: the open title is ${JSON.stringify(open)}, not ${JSON.stringify(want)}${hint(nearMisses(current, want))}. ${typed ? "Draft cleared. " : ""}Nothing sent: ${summary}`);
						}
						if (typed && !draftVisible(current, typed)) {
							await clearDraft(screen, app);
							throw new TargetMismatchError(`Refused: the input box does not show the typed text ${JSON.stringify(firstLine(typed))}. Draft cleared, nothing sent: ${summary}`);
						}
					}
					if (action.action === "click" || action.action === "press") {
						const point = pointFor(current, action);
						await screen.activate(capture.app, capture.pid);
						await screen.click(point.x, point.y);
					} else if (action.action === "keypress") {
						await screen.keys(action.keys ?? [], app);
					} else if (action.action === "typeText" || action.action === "setText") {
						if (action.ref || action.x !== undefined) {
							const point = pointFor(current, action);
							await screen.click(point.x, point.y);
						}
						if (action.action === "setText") await clearDraft(screen, app);
						await screen.paste(action.text ?? "", app);
						typed = action.text ?? "";
					} else {
						throw new Error(`${action.action} is not available in screen mode.`);
					}
					await screen.sleep?.(350);
				}
				serial += 1;
				const after = await recapture("after act");
				const next = makeScreenState(after, serial, full);
				if (expect?.text !== undefined) {
					const until = expect.until ?? "present";
					const seen = after.lines.some((line) => line.text.includes(expect.text ?? ""));
					if (seen !== (until === "present")) await next.waitFor(expect);
				}
				return next;
			},
			navigate: unsupported("navigate"),
			eval: unsupported("eval"),
		};
		for (const key of Object.keys(state)) {
			if (typeof state[key as keyof CuaState] === "function") Object.defineProperty(state, key, { enumerable: false });
		}
		fullOutline.set(state, full);
		return trackMethods(withLook(state));
	};
	let screenSerial = 0;

	/** `state.look(options)` dispatches to the narrower reads, which stay as aliases. */
	const lookOn = (state: CuaState) => async (opts: LookOptions = {}): Promise<string> => {
		const parts: string[] = [];
		if (opts.wait) parts.push(await state.waitFor(opts.wait));
		if (opts.query !== undefined || opts.role !== undefined || opts.capability !== undefined) {
			parts.push(await state.search({ text: opts.query, role: opts.role, capability: opts.capability }));
		} else if (opts.ref && opts.read) parts.push(await state.read(opts.ref, opts.offset));
		else if (opts.ref && opts.inspect) parts.push(await state.inspect(opts.ref));
		else if (opts.ref) parts.push(await state.expand(opts.ref, opts.depth));
		else if (!opts.wait) parts.push(fullOutline.get(state) ?? state.text);
		return parts.join("\n");
	};
	const withLook = (state: CuaState): CuaState => {
		Object.defineProperty(state, "look", { value: lookOn(state), enumerable: false, writable: true, configurable: true });
		return state;
	};

	/**
	 * Pick a window from a roots listing. With several processes of one name, the user's own beats one the
	 * tool launched (brook 11-11: two "Google Chrome" pids, the launched one was picked and went stale).
	 */
	const userPid = async (rows: RootRow[]): Promise<number | undefined> => {
		const pids = [...new Set(rows.map((r) => r.pid).filter((p): p is number => p !== undefined))];
		if (pids.length < 2) return pids[0];
		const args = options.processArgs ?? psArgs;
		for (const pid of pids) if (!isAutomationProcess(await args(pid).catch(() => ""))) return pid;
		return undefined;
	};
	const chooseRoot = async (text: string, want: { pid?: number; windowId?: number }): Promise<{ ref?: string; row?: RootRow }> => {
		const rows = parseRoots(text);
		const ref = pickRoot(rows, { ...want, preferPid: want.pid ?? want.windowId ? undefined : await userPid(rows) });
		return { ref, row: rows.find((r) => r.ref === ref) };
	};
	const describeOrigin = (o: Origin) => (o.app || o.pid ? `the ${o.app ?? "app"} window${o.pid ? ` (pid ${o.pid})` : ""}` : `the page ${o.url}`);
	const staleError = (o: Origin, why: string) =>
		new Error(`${describeOrigin(o)} is gone or was replaced (${why.split("\n")[0].replace(/\s*Call \w+.*$/, "")}); re-finding it once did not help. Check it is open, then cua.look(${o.app ? `{ app: ${JSON.stringify(o.app)} }` : `{ url: ${JSON.stringify(o.url)} }`}) again.`);
	/** Find the window again by app name, or by URL for a browser page, and observe it. */
	const refind = async (o: Origin): Promise<CuaState> => {
		spend("find_roots", `stale recovery ${o.app ?? o.url}`);
		const query = o.pid ? { pid: o.pid } : o.app ? { app: o.app } : { text: o.url };
		const { ref: root } = await chooseRoot(textOf(await operations.find(query)), { pid: o.pid, windowId: o.windowId });
		if (!root) throw new Error("no window");
		spend("observe_ui", `${root} (stale recovery)`);
		return makeState(await operations.observe({ root }), undefined, undefined, o);
	};
	/** Run `call`; on a stale-window error re-find the origin once and run it again against the fresh state. */
	const withRecovery = async <T>(origin: Origin | undefined, call: () => Promise<T>, retry: (fresh: CuaState) => Promise<T>): Promise<T> => {
		try {
			return await call();
		} catch (error) {
			const why = error instanceof Error ? error.message : String(error);
			if (!origin || !STALE_RE.test(why)) throw error;
			let fresh: CuaState;
			try { fresh = await refind(origin); } catch { throw staleError(origin, why); }
			try {
				return await retry(fresh);
			} catch (again) {
				const msg = again instanceof Error ? again.message : String(again);
				if (STALE_RE.test(msg)) throw staleError(origin, msg);
				throw again;
			}
		}
	};

	const makeState = (result: ToolResultLike, previousId?: string, previousOutline?: string, origin?: Origin): CuaState => {
		const id = stateIdOf(result) ?? previousId;
		if (!id) throw new Error("Backend returned no stateId; the observation cannot be used.");
		const raw = textOf(result);
		// The real backend already answers an act with its own delta ("Changes (N, a → b)"), not a
		// full outline. Show that as-is; otherwise diff ourselves. Either way keep a merged outline
		// (new lines first, then the previous ones) so look() and the irreversible/title guards still
		// see refs and labels that did not change.
		const backendDelta = previousOutline !== undefined && /^Changes \(\d+/m.test(raw);
		const full = previousOutline === undefined ? raw : backendDelta ? `${raw}\n${previousOutline}` : raw;
		const text = previousOutline === undefined || backendDelta ? raw : diffOutline(previousOutline, raw, id);
		// Advanced by operations that bump the backend's epoch for this resource.
		let current = id;

		const state: CuaState = {
			id,
			text,
			look: async () => text, // replaced by withLook
			async search(query) {
				spend("search_ui", JSON.stringify(query));
				return textOf(await operations.search({ stateId: id, ...query }));
			},
			async expand(ref, depth) {
				spend("expand_ui", ref);
				return textOf(await operations.expand({ stateId: id, ref, depth }));
			},
			async inspect(ref) {
				spend("inspect_ui", ref);
				return textOf(await operations.inspect({ stateId: id, ref }));
			},
			async read(ref, offset) {
				spend("read_text", ref);
				return textOf(await operations.readText({ stateId: id, ref, offset }));
			},
			async waitFor(condition) {
				spend("wait_for", JSON.stringify(condition));
				return textOf(await operations.waitFor({ stateId: id, ...condition }));
			},
			async act(input, expect, actOptions) {
				const list = Array.isArray(input) ? input : [input];
				if (list.length === 0) throw new Error("act requires at least one action.");
				const mutations = list.filter((a) => MUTATING.has(a.action)).length;
				if (actions + mutations > budget.maxActions) {
					throw new BudgetExceededError(
						`Script exceeded ${budget.maxActions} UI actions. Report progress instead of continuing to act.`,
					);
				}
				const summary = summarizeActions(list);
				const risky = isIrreversible(list, full);
				if (risky) await checkTarget(actOptions?.target, summary, async (target) => {
					if (target.url !== undefined) {
						spend("evaluate_browser", "location.href (target check)");
						const result = await operations.evaluateBrowser({ stateId: current, expression: "location.href" });
						current = stateIdOf(result) ?? current;
						const href = String(extractEvaluationValue(textOf(result)) ?? "");
						if (!urlMatches(href, target.url)) return `page is ${href || "unknown"}, not ${target.url}`;
					}
					if (target.title !== undefined && !outlineHasTitle(full, target.title)) {
						return `no window, heading, or title in this state reads exactly ${JSON.stringify(normalizeName(target.title))}`;
					}
					return undefined;
				});
				if (risky) await gate(summary);
				spend("act_ui", summary);
				actions += mutations;
				record({ kind: "action", name: summary, detail: expect ? JSON.stringify(expect) : "no expect" });
				try {
					return await withRecovery(origin, async () => makeState(await operations.act({ stateId: id, actions: list, expect }), id, full, origin), async (fresh) => {
						// Retry only when every ref still names the same element in the fresh window.
						const freshFull = fullOutline.get(fresh) ?? fresh.text;
						const moved = list.filter((a) => a.ref && labelForRef(freshFull, a.ref) !== labelForRef(full, a.ref));
						if (moved.length) throw new Error(`${describeOrigin(origin ?? {})} was replaced and ${moved.map((a) => a.ref).join(", ")} now point elsewhere; nothing was done. Read the fresh state with cua.look and act again.`);
						spend("act_ui", `${summary} (retry)`);
						return makeState(await operations.act({ stateId: fresh.id, actions: list, expect }), fresh.id, freshFull, origin);
					});
				} catch (error) {
					const raw = error instanceof Error ? error.message : String(error);
					const explained = describeOcclusion(raw);
					if (!explained) throw error;
					throw new Error(explained);
				}
			},
			async navigate(url) {
				spend("navigate_browser", url);
				const go = async (stateId: string) => {
					const result = await operations.navigateBrowser({ stateId, url });
					current = stateIdOf(result) ?? stateId;
					return makeState(result, current, undefined, origin && { url });
				};
				return withRecovery(origin, () => go(current), (fresh) => go(fresh.id));
			},
			/**
			 * Evaluating in a page advances the backend's epoch for that page, so the
			 * state this was called on becomes stale. Track the successor internally
			 * and use it for the next call, so a script can evaluate repeatedly
			 * against the same binding without a stale-state error.
			 */
			async eval(expression) {
				spend("evaluate_browser", expression.slice(0, 120));
				const run = async (stateId: string) => {
					const result = await operations.evaluateBrowser({ stateId, expression });
					current = stateIdOf(result) ?? stateId;
					return extractEvaluationValue(textOf(result));
				};
				return withRecovery(origin, () => run(current), (fresh) => run(fresh.id));
			},
		};
		// Scripts may return states directly or nested in other results. Tool
		// metadata is structured-cloned by the host: expose only the snapshot
		// data to serialization while keeping methods callable in the script.
		for (const key of Object.keys(state)) {
			if (typeof state[key as keyof CuaState] === "function") {
				Object.defineProperty(state, key, { enumerable: false });
			}
		}
		fullOutline.set(state, full);
		return trackMethods(withLook(state));
	};

	const cua: CuaApi = {
		async look(target = {}) {
			if (target.state) return cua.state(target.state);
			if (target.url) return cua.launchBrowser(target.url);
			if (target.mode === "screen") return cua.observe({ app: target.app, pid: target.pid, mode: "screen" });
			if ((target.app || target.pid !== undefined || target.windowId !== undefined) && !target.root) {
				const query = target.pid !== undefined ? { pid: target.pid } : target.app ? { app: target.app } : {};
				const { ref: root, row } = await chooseRoot(await cua.roots(query), { pid: target.pid, windowId: target.windowId });
				const what = target.windowId !== undefined ? `windowId ${target.windowId}` : target.pid !== undefined ? `pid ${target.pid}` : target.app;
				if (!root) throw new Error(`No window found for ${what}. Is it open? cua.roots() lists windows with their pid and windowId.`);
				const origin: Origin = { app: target.app, pid: row?.pid, windowId: row?.windowId };
				return withRecovery(origin, async () => {
					spend("observe_ui", root);
					return makeState(await operations.observe({ root, mode: target.mode }), undefined, undefined, origin);
				}, async (fresh) => fresh);
			}
			return cua.observe({ root: target.root, mode: target.mode });
		},
		async roots(query) {
			spend("find_roots", query ? JSON.stringify(query) : undefined);
			return textOf(await operations.find(query ?? {}));
		},
		async observe(target) {
			if (target?.mode === "screen") {
				if (!target.app) throw new Error('Screen mode needs an app name: cua.look({ app: "WeChat", mode: "screen" }).');
				if (!options.screen) throw new Error("Screen mode is not available on this host.");
				let pid = target.pid;
				if (pid === undefined && options.screen.pidAware) {
					// Two processes of one name: aim at the user's own, not one the tool launched.
					pid = await userPid(parseRoots(await cua.roots({ app: target.app })));
				}
				spend("screen_capture", target.app);
				await options.screen.activate(target.app, pid);
				screenSerial += 1;
				const capture = await options.screen.capture(target.app, pid);
				if (capture.lines.length === 0) {
					throw new Error(`Screen mode: OCR read 0 lines from ${target.app}${pid ? ` (pid ${pid})` : ""}, window ${capture.window.w}x${capture.window.h}${capture.image ? `, image ${capture.image}` : ""}. The window was probably covered, blank, or off screen; check the image and look again.`);
				}
				return makeScreenState({ ...capture, pid }, screenSerial);
			}
			spend("observe_ui", target?.root);
			return makeState(await operations.observe(target ?? {}));
		},
		async launchBrowser(url) {
			if (launches >= MAX_BROWSER_LAUNCHES) {
				throw new Error(
					[
						"This script already launched a browser, and each launch starts another Chrome window that is left running.",
						"Reuse the page you have: keep the state returned by the first launch and call state.navigate(url) to go elsewhere,",
						"or cua.look({ state: id }) to pick it up again in a later call.",
					].join(" "),
				);
			}
			launches += 1;
			spend("launch_browser", url);
			return makeState(await operations.launchBrowser({ url }), undefined, undefined, url ? { url } : undefined);
		},
		async state(stateId) {
			if (!stateId) throw new Error("cua.look({ state }) requires a stateId from an earlier call.");
			// A scoped query is the cheapest way to prove the state is still live and
			// recover its outline; the backend rejects an evicted id.
			spend("search_ui", `rebind ${stateId}`);
			try {
				const result = await operations.search({ stateId, capability: "actionable" });
				return makeState({ ...result, details: { ...(result.details as object), stateId } }, stateId);
			} catch (error) {
				// The backend forgets which window it controls between tool calls, so
				// a rebind in a later call can fail even though the state is fine.
				// That is ordinary, not an error the script should have to handle:
				// re-observe to re-establish the target, then rebind once more.
				if (!MISSING_TARGET_RE.test(error instanceof Error ? error.message : String(error))) throw error;
				spend("observe_ui", "rebind recovery");
				await operations.observe({});
				const result = await operations.search({ stateId, capability: "actionable" });
				return makeState({ ...result, details: { ...(result.details as object), stateId } }, stateId);
			}
		},
	};

	// look is the documented entry point; the old names stay callable but hidden.
	for (const key of ["roots", "observe", "launchBrowser", "state"]) Object.defineProperty(cua, key, { enumerable: false });
	return {
		cua: trackMethods(cua),
		log: (...values) => record({ kind: "log", name: values.map(stringify).join(" ") }),
		events,
		actionCount: () => actions,
		settle: async (graceMs = SETTLE_GRACE_MS) => {
			// Rejections are already neutralised by `track`, so a straggler can no
			// longer crash the host. This only gives in-flight calls a brief chance
			// to finish inside the run; a hung one must not hold the agent, so the
			// wait is bounded rather than unbounded.
			const deadline = (options.now?.() ?? Date.now()) + graceMs;
			while (pending.size > 0 && (options.now?.() ?? Date.now()) < deadline) {
				await Promise.race([
					Promise.allSettled([...pending]),
					new Promise((resolve) => setTimeout(resolve, graceMs)),
				]);
			}
		},
	};
};
