import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const HOST_SERVICES_QUERY = "phi:services:query";

type Send = ExtensionAPI["sendMessage"];
type Tool = Parameters<ExtensionAPI["registerTool"]>[0];
type Message = { customType: string; content: unknown; display?: boolean; details?: unknown };
type Options = Parameters<Send>[1];
type HostSend = (message: Message, options?: Options) => void;
type Injection = { kind: string; summary: string; text: string; passive?: boolean; details?: Record<string, unknown> };
export interface HostServices {
	AUTO_KEY?: string;
	nativeComponent?: <T>(component: T) => T;
	isOrderedWidget?: (key: string) => boolean;
	injectionMessage?: (type: string, input: Injection & { details?: Record<string, unknown> }) => Parameters<Send>[0];
	kvGet?: <T>(key: string, fallback?: T, home?: string) => T;
	kvSet?: (key: string, value: unknown, home?: string) => void;
	kvDel?: (key: string, home?: string) => void;
	logAdd?: (kind: string, data: unknown, at?: number, home?: string) => void;
	logRead?: (kind: string, since?: number, home?: string) => { at: number; data: unknown }[];
	singleInterval?: (name: string, fn: () => void, ms: number) => ReturnType<typeof setInterval>;
	stopSingle?: (name: string, handle?: ReturnType<typeof setInterval>) => void;
	registerMessageRenderer?: (pi: Pick<ExtensionAPI, "registerMessageRenderer">, ...args: Parameters<ExtensionAPI["registerMessageRenderer"]>) => void;
	setScreenPart?: (key: string, value: unknown) => void;
	setOrderedWidget?: (ui: unknown, key: string, content: unknown) => void;
	injector?: (pi: ExtensionAPI, customType: string, send?: Send) => (input: Injection, options?: Options) => void;
	talkSend?: (send: HostSend, message: Message, options?: Options) => void;
	talkSender?: (pi: Pick<ExtensionAPI, "sendMessage">) => Send;
	reportCallbackError?: (error: unknown) => void;
	readConfig?: () => { knobs: unknown; models?: Record<string, { provider: string; family: string; version: string }> };
	configDefaults?: () => { models?: Record<string, { provider: string; family: string; version: string }> };
	installedConfig?: readonly { catalog?: () => { provider: string; id: string }[] }[];
	phiHome?: () => string;
	withSpecialistExposure?: (tool: Tool) => Tool;
}

export function hostServices(pi: Pick<ExtensionAPI, "events">): HostServices {
	const services: HostServices = {};
	pi.events?.emit?.(HOST_SERVICES_QUERY, services);
	return services;
}

/** A plugin-specific integration, supplied only when the Phi host is present. */
export function hostPart<T extends object>(pi: Pick<ExtensionAPI, "events">, name: string): Partial<T> {
	const part: Partial<T> = {};
	pi.events?.emit?.(`phi:host:${name}`, part);
	return part;
}

/** Keep a host query available to helpers owned by one extension instance. */
export function hostBridge<T extends object>(name: string) {
	let owner: Pick<ExtensionAPI, "events"> | undefined;
	return {
		bind(pi: Pick<ExtensionAPI, "events">): Partial<T> { owner = pi; return hostPart<T>(pi, name); },
		get(): Partial<T> { return owner ? hostPart<T>(owner, name) : {}; },
	};
}

export const needsHost = (feature: string, what: string): string => `${feature} needs the Phi app (${what}); run Phi to use it.`;

export type Host = Pick<ExtensionAPI, "events">;
/** Pi invalidates an extension's pi and ctx after /reload or a session replacement; a callback armed by the old instance then throws this. */
const isStale = (error: unknown): boolean =>
	/stale after session replacement or reload|failed to load and its API is no longer active/.test(String((error as Error)?.message ?? error));

const report = (error: unknown, pi?: Host): undefined => {
	// A stale instance goes quiet: its pi cannot even be asked where to report, and nobody is left to read it.
	if (isStale(error)) return undefined;
	let reporter: (error: unknown) => void = console.error;
	try { if (pi) reporter = hostServices(pi).reportCallbackError ?? console.error; }
	catch (lookup) { if (!isStale(lookup)) console.error(lookup); }  // the lookup itself failed: still surface the original error below
	reporter(error);
	return undefined;
};

export function guard<T>(fn: () => T, pi?: Host): T | undefined {
	try { return fn(); }
	catch (error) { return report(error, pi); }
}

export const quietly = <A extends unknown[], T>(fn: (...args: A) => T, pi?: Host) =>
	(...args: A): T | undefined => guard(() => fn(...args), pi);

export const withSpecialistExposure = (pi: Host, tool: Tool): Tool =>
	hostServices(pi).withSpecialistExposure?.(tool) ?? tool;

export { guardAsync as quiet };

export async function guardAsync<T>(fn: () => T | PromiseLike<T>, pi?: Host): Promise<T | undefined> {
	try { return await fn(); }
	catch (error) { return report(error, pi); }
}
