import type { AgentToolResult } from "@earendil-works/pi-coding-agent";
import { listCdpPageContexts } from "./cdp.ts";
import { rankedTextMatch } from "./outline-search.ts";
import type { FindParams } from "./contract.ts";
import { currentPlatformBackend } from "./platform.ts";
import type { PlatformApp as HelperApp, PlatformRoot as HelperWindow } from "./platform-types.ts";
import { scoreWindow } from "./root-selection.ts";
import { normalizeText, trimOrUndefined } from "./bridge-session.ts";
import type { ListWindowsDetails } from "./bridge-types.ts";
import { appMatchesWindowQuery, formatWindowLine, listApps, listWindows, platformRootPairing, platformRootSheetCount, storeBrowserRootRef, storeWindowRefForAppWindow } from "./bridge-windows.ts";

function windowDetails(app: HelperApp, window: HelperWindow): ListWindowsDetails["windows"][number] {
	const storedRef = storeWindowRefForAppWindow(app, window);
	return {
		app: app.appName,
		bundleId: app.bundleId,
		pid: app.pid,
		kind: window.kind,
		windowTitle: window.title || "(untitled)",
		windowId: window.windowId,
		windowRef: storedRef.ref,
		nativeWindowRef: window.windowRef,
		framePoints: window.framePoints,
		scaleFactor: window.scaleFactor,
		isMinimized: window.isMinimized,
		isOnscreen: window.isOnscreen,
		isMain: window.isMain,
		isFocused: window.isFocused,
		isModal: window.isModal,
		sheetCount: platformRootSheetCount(window),
		role: window.role,
		subrole: window.subrole,
		pairing: platformRootPairing(window),
		zOrder: window.zOrder,
		score: scoreWindow(window),
	};
}

function sortWindowDetails(windows: ListWindowsDetails["windows"]): ListWindowsDetails["windows"] {
	return windows.sort((a, b) => b.score - a.score || a.app.localeCompare(b.app) || a.windowTitle.localeCompare(b.windowTitle));
}

// Side effect: stores stable @r refs for discovered windows in runtimeState.
export async function collectWindowDetails(apps: HelperApp[], signal?: AbortSignal): Promise<ListWindowsDetails["windows"]> {
	const perApp = await Promise.all(apps.map(async (app) => ({ app, windows: await listWindows(app.pid, signal) })));
	return sortWindowDetails(perApp.flatMap(({ app, windows }) => windows.map((window) => windowDetails(app, window))));
}

function collectBroadWindowDetails(roots: HelperWindow[]): ListWindowsDetails["windows"] {
	const windows: ListWindowsDetails["windows"] = [];
	for (const window of roots) {
		if (!window.pid) continue;
		windows.push(windowDetails({ appName: window.appName ?? "Unknown App", bundleId: window.bundleId, pid: window.pid }, window));
	}
	return sortWindowDetails(windows);
}

async function windowDetailsForFind(query: FindParams, signal?: AbortSignal): Promise<ListWindowsDetails["windows"]> {
	if (!query.app && !query.bundleId && !Number.isFinite(query.pid)) {
		return collectBroadWindowDetails(await currentPlatformBackend.listRoots({}, signal));
	}
	const apps = (await listApps(signal)).filter((app) => appMatchesWindowQuery(app, query));
	return await collectWindowDetails(apps, signal);
}

export async function performListWindows(params: FindParams, signal?: AbortSignal): Promise<AgentToolResult<ListWindowsDetails>> {
	const rawParams = params ?? {};
	const query: FindParams = {
		text: trimOrUndefined(rawParams.text),
		app: trimOrUndefined(rawParams.app),
		bundleId: trimOrUndefined(rawParams.bundleId),
		pid: Number.isFinite(rawParams.pid) ? Math.trunc(rawParams.pid!) : undefined,
		kind: rawParams.kind,
	};
	const desktopForest = await windowDetailsForFind(query, signal);
	const includeBrowserPages = !query.pid && !query.bundleId && (!query.app || normalizeText(query.app) === "browser");
	const browserForest: ListWindowsDetails["windows"] = !includeBrowserPages ? [] : (await listCdpPageContexts().catch(() => []))
		.map((page) => ({
			app: "Browser",
			pid: 0,
			kind: "browser_page",
			windowTitle: page.title || page.url,
			windowRef: storeBrowserRootRef(page.contextId),
			framePoints: { x: 0, y: 0, w: 1, h: 1 },
			scaleFactor: 1,
			isMinimized: false,
			isOnscreen: true,
			isMain: false,
			isFocused: false,
			isModal: false,
			zOrder: Number.MAX_SAFE_INTEGER,
			score: 0,
			url: page.url,
		}));
	const allRoots = [...desktopForest, ...browserForest];
	const forest = allRoots.filter((root) => !query.kind || root.kind === query.kind);
	const ranked = forest.map((root, order) => ({ root, order, match: query.text ? rankedTextMatch([root.app, root.windowTitle], query.text) : { reason: "filter" as const, score: 1 } }))
		.filter((entry) => entry.match)
		.sort((a, b) => b.match!.score - a.match!.score || Number(b.root.isFocused) - Number(a.root.isFocused) || a.root.zOrder - b.root.zOrder || a.order - b.order);
	const totalMatches = ranked.length;
	const windows = ranked.slice(0, 12).map((entry) => entry.root);
	const details: ListWindowsDetails = { tool: "find_roots", query, windows, totalMatches, returned: windows.length, hasMore: totalMatches > windows.length };
	const lines = windows.map(formatWindowLine);
	const text = lines.length
		? `Found ${totalMatches} matching root${totalMatches === 1 ? "" : "s"}; returned ${windows.length}${totalMatches > windows.length ? ". Refine the filters for additional roots" : ""}. Use @r refs with observe_ui({ root: "@rN" }).\n${lines.join("\n")}`
		: query.text || query.app || query.bundleId || query.pid || query.kind
			? "No roots matched the supplied filters."
			: "No roots are currently visible to pi-computer-use.";
	return { content: [{ type: "text", text }], details };
}
