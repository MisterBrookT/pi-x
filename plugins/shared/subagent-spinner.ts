import { hostServices, quietly, type Host } from "./host-services.ts";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Component, TUI } from "@earendil-works/pi-tui";
import { tickSubscribe, tickUnsubscribe } from "./screen-tick.ts";
import { isOrderedWidget, setOrderedWidget } from "./widget-order.ts";

/** A Proxy must return read-only, non-configurable properties as they are (Pi 1.5 ctx.executeTool); bind only the rest. */
function passThrough(target: object, property: PropertyKey, receiver: unknown) {
  const value = Reflect.get(target, property, receiver);
  if (typeof value !== "function") return value;
  const d = Object.getOwnPropertyDescriptor(target, property);
  return d && !d.configurable && !d.writable ? value : value.bind(target);
}

import { SUBAGENT_SPINNER_FRAMES, SUBAGENT_SPINNER_INTERVAL_MS } from "./subagent-line.ts";
export { SUBAGENT_SPINNER_FRAMES, SUBAGENT_SPINNER_INTERVAL_MS };
/** Widget keys owned by pi-subagents that render running spinners. */
const OWNED_LINE_KEY = "subagent-async";
const ANIMATED_WIDGET_KEYS = new Set(["subagent-async", "subagent-fleet-status"]);

export const spinnerFrameStep = (now: number, intervalMs = SUBAGENT_SPINNER_INTERVAL_MS): number =>
  Math.floor(now / intervalMs);

/** Use one animation clock; adding upstream's slower frame would skip frames. */
export const advanceSpinnerFrames = (line: string, steps: number): string => {
  const count = SUBAGENT_SPINNER_FRAMES.length;
  const frame = SUBAGENT_SPINNER_FRAMES[((steps % count) + count) % count];
  return [...line].map(character => SUBAGENT_SPINNER_FRAMES.includes(character) ? frame : character).join("");
};

export const hasSpinnerFrame = (lines: readonly string[]): boolean =>
  lines.some(line => [...line].some(character => SUBAGENT_SPINNER_FRAMES.includes(character)));

type WidgetFactory = (tui: TUI, theme: ExtensionContext["ui"]["theme"]) => Component & { dispose?(): void };

interface SpinnerTimers {
  setInterval: typeof setInterval;
  clearInterval: typeof clearInterval;
  now: () => number;
}

let widgetIds = 0;
const defaultTimers: SpinnerTimers = { setInterval: ((f: any, ms: any) => setInterval(quietly(f), ms)) as typeof setInterval, clearInterval: (t: any) => clearInterval(t), now: () => Date.now() };

/**
 * Repaint an existing subagent widget at pi's native spinner cadence.
 * The upstream component caches its lines per 1s frame, so the animation is
 * applied to the rendered output instead of re-collecting fleet state.
 */
export const animateSubagentWidget = (
  factory: WidgetFactory,
  { intervalMs = SUBAGENT_SPINNER_INTERVAL_MS, timers = defaultTimers }: { intervalMs?: number; timers?: SpinnerTimers } = {},
): WidgetFactory => (tui, theme) => {
  const inner = factory(tui, theme);
  let timer: ReturnType<typeof setInterval> | string | undefined;
  // brook 11-20 (one spinner): the real clock is the shared screen tick (shared/screen-tick.ts), never an own interval.
  const shared = timers === defaultTimers;
  const stopTimer = () => {
    if (!timer) return;
    if (shared) tickUnsubscribe(timer as string); else timers.clearInterval(timer as ReturnType<typeof setInterval>);
    timer = undefined;
  };
  const startTimer = () => {
    if (timer) return;
    if (shared) { timer = `subagent-widget-${++widgetIds}`; tickSubscribe(timer, { ms: intervalMs, tui }); return; }
    timer = timers.setInterval(() => tui.requestRender(), intervalMs);
    (timer as any).unref?.();
  };
  const overrides = {
    render: (width: number) => {
      const lines = inner.render(width);
      if (!hasSpinnerFrame(lines)) {
        stopTimer();
        return lines;
      }
      startTimer();
      const steps = spinnerFrameStep(timers.now(), intervalMs);
      return lines.map(line => advanceSpinnerFrames(line, steps));
    },
    invalidate: () => inner.invalidate?.(),
    dispose: () => {
      stopTimer();
      inner.dispose?.();
    },
  };
  return new Proxy(inner, {
    get(target, property, receiver) {
      if (property === "render" || property === "invalidate" || property === "dispose") return overrides[property];
      return passThrough(target, property, receiver);
    },
  });
};

const animatedContexts = new WeakMap<object, ExtensionContext>();
const animatedUis = new WeakMap<object, ExtensionContext["ui"]>();

/**
 * Wrap an extension context so pi-subagents widgets animate at the native cadence.
 * Wrappers are cached per underlying object because upstream compares context and
 * ui identity to decide when to re-register widgets.
 */
export function withAnimatedSubagentWidgets<C extends ExtensionContext>(ctx: C, pi?: Host): C {
  const services = pi ? hostServices(pi) : {};
  const nativeComponent = services.nativeComponent ?? (<T>(value: T) => value);
  if (!ctx || typeof ctx !== "object" || ctx.mode !== "tui") return ctx;
  // The map only holds a Proxy of its own key, so the cached value has the key's type.
  const cachedContext = animatedContexts.get(ctx) as C | undefined;
  if (cachedContext) return cachedContext;
  const animated = new Proxy(ctx, {
    get(target, property, receiver) {
      if (property !== "ui") {
        return passThrough(target, property, receiver);
      }
      const ui = target.ui;
      if (!ui) return ui;
      const cachedUi = animatedUis.get(ui);
      if (cachedUi) return cachedUi;
      const wrappedUi = new Proxy(ui, {
        get(uiTarget, uiProperty, uiReceiver) {
          // brook 11-14: the open subagent view (upstream fleet, ui.custom) reads like native Pi too.
          if (uiProperty === "custom" && typeof (uiTarget as any).custom === "function") return (factory: unknown, ...rest: unknown[]) =>
            (uiTarget as any).custom(typeof factory === "function" ? (...a: unknown[]) => { const c = (factory as (...x: unknown[]) => unknown)(...a); return c instanceof Promise ? c.then(nativeComponent) : nativeComponent(c); } : factory, ...rest);
          if (uiProperty !== "setWidget") {
            return passThrough(uiTarget, uiProperty, uiReceiver);
          }
          return (key: string, content: unknown, options?: unknown) => {
            // brook 11-11 (ghost helpers): with asyncWidget off, pi-subagents still calls setWidget("subagent-async", undefined)
            // after every jobs change, steer, compaction and tool_result, which removed Phi's own line under the same key.
            // Phi owns that key (plugins/subagents/subagent-widget.ts); upstream's clear is dropped here.
            if (key === OWNED_LINE_KEY && content === undefined) return;
            const anim = ANIMATED_WIDGET_KEYS.has(key) && typeof content === "function"
              ? animateSubagentWidget(content as WidgetFactory)
              : content;
            // brook 11-14: upstream widget rows read like native Pi too (core/native-text.ts).
            const own = ANIMATED_WIDGET_KEYS.has(key) || key.startsWith("subagent");
            const wrapped = !own ? anim : typeof anim === "function" ? (...a: unknown[]) => nativeComponent((anim as (...x: unknown[]) => unknown)(...a))
              : anim;  // string-array widgets are left as given: they have no width to fit
            // The subagent lines take their fixed place, directly above the input (brook 11-09).
            if (isOrderedWidget(key) && (options as { placement?: string } | undefined)?.placement !== "belowEditor") return setOrderedWidget(uiTarget, key, wrapped);
            return (uiTarget.setWidget as (key: string, content: unknown, options?: unknown) => void)(key, wrapped, options);
          };
        },
      });
      animatedUis.set(ui, wrappedUi);
      return wrappedUi;
    },
  });
  animatedContexts.set(ctx, animated);
  return animated;
}
