// The pi-subagents fleet line (npm, unpatched) behind Phi's wrapper, plugins/subagents/fleet-line.ts.
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
const { SubagentFleetStatus } = await jiti.import("../../node_modules/pi-subagents/src/tui/fleet-status.js");
const { withFleetLine } = await jiti.import("../../plugins/subagents/fleet-line.ts");

export function fleetThroughWrapper(text = "") {
	const widgets = {}; let input;
	const editor = { render() {}, invalidate() {}, handleInput() {}, getText: () => text, setText() {} };
	const tui = { focusedComponent: editor, requestRender() {} };
	const ui = { getEditorText: () => text, notify() {}, onTerminalInput: fn => { input = fn; return () => {}; }, setWidget: (k, v) => { widgets[k] = typeof v === "function" ? v(tui, { fg: (_c, s) => s, bold: s => s }) : v; } };
	const state = { asyncJobs: new Map([["r1", { asyncId: "r1", status: "running", agents: ["worker"], sessionId: "s", startedAt: Date.now(), updatedAt: Date.now() }]]), foregroundRuns: new Map(), foregroundControls: new Map(), fleetJobs: new Map() };
	const f = new SubagentFleetStatus(state, () => {}, { placement: "belowEditor" });
	f.setContext(withFleetLine({ hasUI: true, cwd: "/", sessionManager: { getSessionId: () => "s", getSessionFile: () => "s" }, ui }));
	f.hasInlineSurface = () => true;
	return { f, key: d => input(d), lines: () => widgets["subagent-fleet-status"]?.render(120) ?? [], dispose: () => f.dispose() };
}
