import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { matchesKey } from "@earendil-works/pi-tui";

/**
 * Phi's two changes to pi-subagents' fleet line under the input, made from outside the package (brook 12-15: no patch):
 * - brook 11-10: ↓ on an empty input is 4u's; the subagent line opens only with ←.
 * - brook 12-02: no collapsed summary line ("5 active agents · ... ↓/← to inspect"); the helpers strip above shows it.
 * Only the fleet status uses ui.onTerminalInput from the ctx pi-subagents gets, and it is open exactly when its roster
 * (header "↑↓/jk select") is drawn, so the wrapper reads its state from what it last drew.
 */
const FLEET_KEY = "subagent-fleet-status";
const ROSTER = "↑↓/jk select";
type Lines = string[];
type Factory = (tui: unknown, theme: unknown) => { render(width: number): Lines } & Record<string, unknown>;

const wrapped = new WeakMap<object, ExtensionContext>();
const wrappedUi = new WeakMap<object, ExtensionContext["ui"]>();

function bind(target: object, property: PropertyKey) {
  const value = Reflect.get(target, property);
  if (typeof value !== "function") return value;
  const d = Object.getOwnPropertyDescriptor(target, property);
  return d && !d.configurable && !d.writable ? value : value.bind(target);
}

function fleetUi(ui: ExtensionContext["ui"]): ExtensionContext["ui"] {
  const cached = wrappedUi.get(ui);
  if (cached) return cached;
  let open = false;
  const proxy = new Proxy(ui, {
    get(target, property) {
      if (property === "onTerminalInput") return (handler: (data: string) => unknown) =>
        target.onTerminalInput(((data: string) => (!open && matchesKey(data, "down") ? undefined : handler(data))) as never);
      if (property === "setWidget") return (key: string, content: unknown, options?: unknown) => {
        const factory = key === FLEET_KEY && typeof content === "function" ? ((tui: unknown, theme: unknown) => {
          const c = (content as Factory)(tui, theme);
          return { ...c, render: (width: number) => { const lines = c.render(width); open = lines.some(l => l.includes(ROSTER)); return open ? lines : []; } };
        }) : content;
        if (key === FLEET_KEY && content === undefined) open = false;
        return (target.setWidget as (k: string, c: unknown, o?: unknown) => void)(key, factory, options);
      };
      return bind(target, property);
    },
  });
  wrappedUi.set(ui, proxy);
  return proxy;
}

/** The ctx pi-subagents sees; cached per object because it compares ctx and ui identity. */
export function withFleetLine<T>(ctx: T): T {
  const c = ctx as unknown as ExtensionContext;
  if (!c || typeof c !== "object" || !c.hasUI || !c.ui) return ctx;
  const cached = wrapped.get(c);
  if (cached) return cached as unknown as T;
  const proxy = new Proxy(c, { get: (target, property) => property === "ui" ? fleetUi(target.ui) : bind(target, property) });
  wrapped.set(c, proxy);
  return proxy as unknown as T;
}
