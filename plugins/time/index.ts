import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { registerMessageRenderer } from "../core/shown-renderers.ts";
import { dropDisplayOnly, ONLY_YOU } from "../core/display-only.ts";
import { indexAll, rowsSince } from "./store.ts";
import { columns, parseArgs, render } from "./report.ts";
import { renderUsage, usageRows, watchSlashCommands } from "../core/usage.ts";

export const MSG = "phi-time";

/** brook 12-08: /time [week|day] [repo], where agent time goes (read-only, display only, never sent to the model). */
export default function time(pi: ExtensionAPI) {
	pi.registerCommand?.("time", { description: "Where agent time goes: hours per category per week, avoidable waits ([week|day] [repo]); /time usage: slash command and phone action counts, 30 days", handler: async (args: string) => {
		const o = parseArgs(args);
		let text: string;
		if (args.trim() === "usage") text = renderUsage(usageRows());
		else try {
			const from = columns(o.span, Date.now())[0]!;
			indexAll(undefined, from); // only files touched in range; the first full index runs as a background job
			text = render(rowsSince(from, o.repo), o).join("\n");
		} catch (e: any) { text = `time report failed: ${e?.message ?? e}`; }
		pi.sendMessage({ customType: MSG, content: text, display: true, details: { text } }, { triggerTurn: false });
	} });
	pi.on("session_start", (_e, ctx) => watchSlashCommands(pi, ctx));
	pi.on("context", (event: any) => dropDisplayOnly(event.messages));
	registerMessageRenderer(pi, MSG, (m: any, _o: any, theme: any) => new Text(`${theme.bg("selectedBg", theme.fg("muted", ` ${ONLY_YOU} `))}\n${theme.fg("dim", String(m.content ?? ""))}`, 0, 0));
}
