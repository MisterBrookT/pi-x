import { colorize, renderFitted } from "../core/mermaid.ts";

export const host = () => ({
	render(src: string, width: number) {
		const art = renderFitted(src, width);
		return art.warnings.length || !art.plain.length || art.width > width ? undefined : colorize(art);
	},
});
