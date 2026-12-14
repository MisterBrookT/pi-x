import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { registerMessageRenderer } from "../core/shown-renderers.ts";
import { dropDisplayOnly, ONLY_YOU } from "../core/display-only.ts";
import { indexAll, rowsSince } from "./store.ts";
import { columns, parseArgs, render } from "./report.ts";
import { renderUsage, usageRows, watchSlashCommands } from "../core/usage.ts";

// The base's display-only list names this type (core/display-only.ts), so it keeps its old name.
export const MSG = "phi-time";
const DAY = 86400_000;

/** brook 12-14: /pulse replaces /time (12-08): where agent time goes, one line per session with a verdict (read-only, display only, never sent to the model). */
export default function pulse(pi: ExtensionAPI) {
	pi.registerCommand?.("pulse", { description: "Where agent time goes: one line per session (agent/wait/run %, ok or the top waits), hours per category ([week|day] [repo]); /pulse usage: slash command and phone action counts, 30 days", handler: async (args: string) => {
		const o = parseArgs(args);
		let text: string;
		if (args.trim() === "usage") text = renderUsage(usageRows());
		else try {
			const now = Date.now(), from = Math.min(columns(o.span, now)[0]!, now - DAY);
			indexAll(undefined, from); // only files touched in range; the first full index runs as a background job
			text = render(rowsSince(from, o.repo), o, now).join("\n");
		} catch (e: any) { text = `pulse report failed: ${e?.message ?? e}`; }
		pi.sendMessage({ customType: MSG, content: text, display: true, details: { text } }, { triggerTurn: false });
	} });
	pi.on("session_start", (_e, ctx) => watchSlashCommands(pi, ctx));
	pi.on("context", (event: any) => dropDisplayOnly(event.messages));
	registerMessageRenderer(pi, MSG, (m: any, _o: any, theme: any) => new Text(`${theme.bg("selectedBg", theme.fg("muted", ` ${ONLY_YOU} `))}\n${theme.fg("dim", String(m.content ?? ""))}`, 0, 0));
}
