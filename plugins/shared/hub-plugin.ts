// pi-x's own copy of phi's plugins/core/hub-plugin.ts (2026-12-25): the same shared keys, so both see one state when phi is there.
// How a feature plugs into the phone hub (plugins/remote): its own API routes, phone events,
// extra fields on sessions, and which routes the relay may forward. The hub itself names no feature.

/** A live session as plugins see it; the optional fields are what its snapshot says (parent, role = PHI_AGENT, run = PHI_RUN). */
export interface HubLiveSession { id: string; name: string; cwd: string; busy: boolean; pid?: number; parent?: string; waiting?: number; asks?: string; role?: string; run?: string; todos?: { text: string; status: string }[]; named?: boolean; helpers?: { session?: string; task: string }[] }
interface HubPush { title: string; body: string; session: string; tag: string; view?: string }

/** What the hub lends a plugin. */
export interface HubContext {
	/** Send an event to every connected phone. */
	publish(event: string, data: unknown): void;
	/** Push a notification (skipped when push is off). */
	notify(message: HubPush): void;
	liveSessions(): HubLiveSession[];
	/** Queue a prompt into a live session (follow-up if busy). False if that session is not connected. */
	queue(session: string, text: string): boolean;
	/** A quiet line the session sees on its next turn; it never starts a turn. */
	note?(session: string, text: string): boolean;
	/** Re-send one session and the session list to phones (after the plugin's session fields changed). */
	refreshSession(session: string): void;
}

export interface HubRouteResult { status: number; body: unknown }

/** One feature's hub side. Every hook is optional. */
interface HubPluginInstance {
	/** Answer an /api request, or return undefined to let the hub continue. */
	route?(method: string, path: string, body: () => Promise<any>): Promise<HubRouteResult | undefined> | HubRouteResult | undefined;
	/** Events every phone gets when it connects: [event, data]. */
	initial?(): [string, unknown][];
	/** Extra fields on a session-list row / full session. */
	summary?(session: string): Record<string, unknown> | undefined;
	/** `snapshot` is the session as the Mac sent it (read-only), so a plugin can fill a missing screen part. */
	session?(session: string, snapshot?: { screen?: unknown }): Record<string, unknown> | undefined;
	sessionJoined?(session: string): void;
	close?(): void;
}
export type HubPlugin = (ctx: HubContext) => HubPluginInstance;

/** One phone-page piece a plugin adds (its `web.ts` exports `web`): `text` goes right after the base piece `after`
 * (a path under plugins/remote/web/, as in its pieces.ts), so cascade order and script globals stay as the page expects.
 * `feature` is the features.json switch that turns it off. */
interface WebPiece { feature: string; file: string; after: string; text: string }
export interface WebPieces { css: WebPiece[]; js: WebPiece[] }

/** A background job the always-running hub service starts once (a plugin's hub.ts exports it as `job`); returns its stop. */
export type HubJob = (log: (line: string) => void) => () => void;

/** Relay allow-list entries a plugin adds: phone requests the relay may forward to the Mac. */
export type RelayRule = (path: string, method: string) => boolean;

// Plugins register here when Pi loads them; the hub reads the registry when it starts. On globalThis
// because Pi may load each extension as its own module graph.
interface Registry { hub: Map<string, HubPlugin>; relay: Map<string, RelayRule> }
const registry = (): Registry => ((globalThis as { __phiHubPlugins?: Registry }).__phiHubPlugins ??= { hub: new Map(), relay: new Map() });

/** Add a feature to the hub: its routes and events, and the phone requests the relay may forward. */
export function registerHubPlugin(name: string, plugin: HubPlugin, relay?: RelayRule): void {
	registry().hub.set(name, plugin);
	if (relay) registry().relay.set(name, relay);
}
