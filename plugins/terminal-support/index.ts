import { quietly } from "../shared/host-services.ts";
import { tickSubscribe, tickUnsubscribe } from "../shared/screen-tick.ts";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { setCapabilityOverrides } from "@earendil-works/pi-tui";
import { installOttyKittySync, isLocalOtty } from "./otty-kitty-sync.ts";
import { ottyCapabilities } from "./terminal-support.ts";
import { closeOwnPaneLater } from "./close-tab.ts";
import { ownProgramStatus } from "./program-status.ts";
import { backgroundState } from "../shared/background-state.ts";
import { runningSubagents, waitText } from "../shared/screen-parts.ts";
import { QUESTION_CLOSE, QUESTION_OPEN } from "../shared/ask-question.ts";

// The tab status follows the session within a second; faster would only re-send the same status.
const REPORT_MS = 1000;

/** Show inline images and clickable links in Otty; see src/terminal-support.ts and src/otty-kitty-sync.ts. */
export default function terminalSupport(pi: ExtensionAPI) {
  const overrides = ottyCapabilities();
  // Pi resets capability overrides from its settings when InteractiveMode starts and on reload, which dropped these
  // (12-05: no images in Otty without PI_IMAGE_PROTOCOL in the shell). Its detection reads these env vars every time.
  if (overrides.images) process.env.PI_IMAGE_PROTOCOL = overrides.images;
  if (overrides.hyperlinks) process.env.PI_HYPERLINKS = "1";
  if (Object.keys(overrides).length) setCapabilityOverrides(overrides);
  if (!isLocalOtty()) return;
  // An empty widget is the public way to reach the TUI's terminal. The filter stays installed for the
  // process: Pi disposes widgets before a resume, new session, or reload and repaints the transcript
  // (including images) before session_start runs again, so removing it on dispose left those frames unfiltered.
  // A quit (not reload/new/resume) closes this Otty tab: dead "To resume" tabs never pile up (brook 11-08).
  let tui = false, busy = false, question: string | undefined, status: ReturnType<typeof ownProgramStatus> | undefined, timer = false;
  // Otty's sidebar row: the same live line as the spinner row (program-status.ts), sent on change only.
  const report = () => status?.report({ busy, question, wait: waitText(), workers: runningSubagents(), jobs: backgroundState(pi).running });
  pi.on("agent_start", () => { busy = true; report(); });
  pi.on("agent_settled", () => { busy = false; report(); });
  pi.events.on(QUESTION_OPEN, (d: any) => { question = d?.id ? String(d.id) : question; report(); });
  pi.events.on(QUESTION_CLOSE, (d: any) => { if (d?.id === question) question = undefined; report(); });
  pi.on("session_shutdown", (event) => { if (timer) tickUnsubscribe("otty-report"); timer = false; if (tui && event.reason === "quit") closeOwnPaneLater(); });
  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    tui = true;
    ctx.ui.setWidget("phi-otty-kitty-sync", (tui) => {
      installOttyKittySync(tui.terminal);
      status = ownProgramStatus(tui.terminal);
      // brook 11-20 (one spinner): the tab report rides the shared screen tick (shared/screen-tick.ts), no own interval.
      if (!timer) { timer = true; tickSubscribe("otty-report", { ms: REPORT_MS, fn: quietly(report, pi) }); }
      report();
      return { render: () => [], invalidate() {} };
    });
  });
}
