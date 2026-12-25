import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { ensurePermissions, type PermissionKind, type PermissionStatus } from "./permissions.ts";
import { toBoolean, toFiniteNumber, toOptionalString } from "./coerce.ts";
import type { PlatformDiagnostics, PlatformReadyState } from "./platform-types.ts";
import { HELPER_APP_PATH, macosHelper } from "./macos-helper.ts";
import { assertPlatformArchitecture } from "./architecture.ts";

const GRANT_INSTRUCTIONS =
	"Grant Accessibility and Screen Recording to pi-computer-use.app in System Settings → Privacy & Security. " +
	"Screen Recording lets the agent see the window; Accessibility lets it interact with the window.";

const SIGNING_MIGRATION_WARNING =
	"If these permissions were enabled before this install/update, macOS invalidated the old grants because " +
	"pi-computer-use.app was re-signed. Re-enable both toggles for the newly signed helper. " +
	"If a toggle is already on, switch it off and on again.";

const macosPermissionKinds = [
	{ kind: "accessibility" as const, openOption: "Open Accessibility Settings (missing)" },
	{ kind: "screenRecording" as const, openOption: "Open Screen Recording Settings (missing)" },
];

function permissionStatusSummary(status: PermissionStatus): string {
	const lines = [
		`Accessibility: ${status.accessibility ? "granted" : "missing"}`,
		`Screen Recording: ${status.screenRecording ? "granted" : "missing"}`,
	];
	if (status.screenRecordingPreflight && !status.screenRecording) {
		lines.push(
			"(Screen Recording reads granted in the TCC database but a live capture probe failed — " +
			"the grant likely belongs to a different app identity, or the helper needs a restart.)",
		);
	}
	return lines.join("; ");
}

function permissionPrompt(status: PermissionStatus, helperPath: string, hint?: string): string {
	return [
		"pi-computer-use needs macOS permissions for its helper app.",
		permissionStatusSummary(status),
		"",
		`Helper: pi-computer-use.app (${helperPath})`,
		hint,
		"",
		`Important: ${SIGNING_MIGRATION_WARNING}`,
		"",
		"pi-computer-use.app is already listed in the pane(s) — enable its toggle, then choose Recheck.",
	].filter(Boolean).join("\n");
}

function missingPermissionMessage(kinds: PermissionKind[]): string {
	return `Still missing after restart: ${kinds.join(" and ")}. ${SIGNING_MIGRATION_WARNING} Then choose Recheck again.`;
}

async function checkPermissions(signal?: AbortSignal): Promise<PermissionStatus> {
	const result = await macosHelper.command<any>("checkPermissions", {}, { signal });
	const rawSource = result?.source;
	return {
		accessibility: toBoolean(result?.accessibility),
		// Authoritative: the helper's live ScreenCaptureKit probe.
		screenRecording: toBoolean(result?.screenRecordingCapturable),
		// Keep the preflight value separate: disagreement means stale per-process
		// TCC cache or a grant row belonging to another app identity.
		screenRecordingPreflight: toBoolean(result?.screenRecordingPreflight),
		source: rawSource && typeof rawSource === "object"
			? {
				// macOS attributes Accessibility / Screen Recording grants to the
				// responsible process at the top of the launch chain. "helper-app"
				// is the canonical installed app via LaunchServices; "caller" means
				// grants would attach to the launching app instead.
				attribution: rawSource.attribution === "helper-app" ? "helper-app" : "caller",
				pid: Math.trunc(toFiniteNumber(rawSource.pid, 0)) || undefined,
				parentPid: Math.trunc(toFiniteNumber(rawSource.parentPid, 0)) || undefined,
				executablePath: toOptionalString(rawSource.executablePath),
				parentPath: toOptionalString(rawSource.parentPath),
				parentBundleId: toOptionalString(rawSource.parentBundleId),
				os: toOptionalString(rawSource.macOS),
			}
			: undefined,
	};
}

async function registerPermissions(signal?: AbortSignal): Promise<void> {
	// Raises the Accessibility prompt and performs a real ScreenCaptureKit
	// capture attempt so pi-computer-use.app is pre-listed in both Settings
	// panes; the user only flips toggles, no "+" path picking.
	await macosHelper.command("registerPermissions", {}, { signal, timeoutMs: 15_000 });
}

async function startHelper(signal?: AbortSignal): Promise<PlatformDiagnostics> {
	await macosHelper.ensureInstalled(signal);
	if (!(await macosHelper.ensureDaemon(signal))) {
		throw new Error(`pi-computer-use helper app daemon did not start. Helper app: ${HELPER_APP_PATH}`);
	}
	const helperDiagnostics = await macosHelper.ensureProtocol(signal);
	assertPlatformArchitecture("macOS", helperDiagnostics);
	return helperDiagnostics;
}

const missingNames = (status: PermissionStatus): string[] =>
	[...(status.accessibility ? [] : ["Accessibility"]), ...(status.screenRecording ? [] : ["Screen Recording"])];

/** Before every computer call. A missing permission fails at once and never asks on screen: the call would wait for an answer nobody gives. */
export async function ensureMacosReady(state: PlatformReadyState, signal?: AbortSignal): Promise<PlatformReadyState> {
	const helperDiagnostics = await startHelper(signal);
	const cached = state.permissionStatus;
	if (cached && missingNames(cached).length === 0 && Date.now() - state.lastPermissionCheckAt < 2_000) return { ...state, helperDiagnostics };

	let permissionStatus = await checkPermissions(signal);
	if (missingNames(permissionStatus).length > 0) {
		// A running helper keeps its old answer after the user turned a switch on; a new one reads it again.
		await macosHelper.restart(signal);
		permissionStatus = await checkPermissions(signal);
	}
	const missing = missingNames(permissionStatus);
	if (missing.length > 0) {
		throw new Error(
			`The computer tool cannot run: ${missing.join(" and ")} ${missing.length > 1 ? "are" : "is"} off for pi-computer-use.app (${HELPER_APP_PATH}) in System Settings → Privacy & Security. ` +
			"Only the user can turn this on. Do not retry: use another way (opencli, a CLI or an API).",
		);
	}
	return { permissionStatus, lastPermissionCheckAt: Date.now(), helperDiagnostics };
}

/** The setup dialog, only for a person who runs the check action: asks for each missing permission until it is on or he cancels. */
export async function setupMacosPermissions(ctx: ExtensionContext, signal?: AbortSignal): Promise<void> {
	await startHelper(signal);
	const status = await checkPermissions(signal);
	// Attribution "caller" means the helper is not running as the
	// canonical installed app — grants would attach to the wrong identity.
	const permissionHint = status.source?.attribution === "caller"
		? `Warning: the helper is not running as the installed pi-computer-use.app (executable: ${status.source?.executablePath ?? "unknown"}). Grants made now would attach to the launching app instead. Restart Pi so the canonical helper is used.`
		: undefined;
	await ensurePermissions(
		ctx,
		{
			kinds: macosPermissionKinds,
			copy: {
				nonInteractiveError: (helperPath) => `pi-computer-use setup requires an interactive session. Start pi in interactive mode. ${GRANT_INSTRUCTIONS}\nHelper path: ${helperPath}`,
				prompt: permissionPrompt,
				incompleteError: (helperPath) => `pi-computer-use setup is incomplete. ${GRANT_INSTRUCTIONS} Helper path: ${helperPath}`,
				stillMissing: missingPermissionMessage,
			},
			checkPermissions: (permissionSignal) => checkPermissions(permissionSignal ?? signal),
			registerPermissions: (permissionSignal) => registerPermissions(permissionSignal ?? signal),
			openPermissionPane: async (kind, permissionSignal) => {
				await macosHelper.command("openPermissionPane", { kind }, { signal: permissionSignal ?? signal });
			},
			restartHelper: (permissionSignal) => macosHelper.restart(permissionSignal ?? signal),
			permissionHint,
		},
		HELPER_APP_PATH,
		signal,
	);
}
