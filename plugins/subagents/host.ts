import { registerStripPreview, stripValue, stripWidth } from "../shared/strip-registry.ts";
import { previewSubagents } from "./subagent-widget.ts";

export function host() {
	registerStripPreview("subagents", (width, theme, now) => previewSubagents(width, theme, now, stripValue("subagents"), stripWidth("subagents")));
	return { stripValue, stripWidth };
}
