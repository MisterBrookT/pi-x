import { macosBackend } from "./macos-backend.ts";
import { isBrowserApp, isChromeFamilyApp, openBrowserLocationWithAppleScript } from "./macos-browser.ts";
import { ensureMacosReady } from "./macos-permissions.ts";
import type { ComputerUsePlatformBackend } from "./platform-types.ts";

// Phi runs computer use on macOS only.
export const currentPlatformBackend: ComputerUsePlatformBackend = {
	ensureReady: ensureMacosReady,
	listApps: macosBackend.listApps,
	listRoots: macosBackend.listRoots,
	getFrontmost: macosBackend.getFrontmost,
	focusWindow: macosBackend.focusWindow,
	observe: macosBackend.observe,
	act: macosBackend.act,
	readText: macosBackend.readText,
	waitFor: macosBackend.waitFor,
	isBrowserApp,
	isChromeFamilyApp,
	openBrowserLocation: openBrowserLocationWithAppleScript,
};
