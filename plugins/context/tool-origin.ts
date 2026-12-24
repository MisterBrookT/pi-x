import type { ToolInfo } from "@earendil-works/pi-coding-agent";

type ToolSource = { sourceInfo?: Partial<ToolInfo["sourceInfo"]> };

/** Drop the scope, so `@brooktang/pi-x` reads as `pi-x` in a narrow list. */
const unscope = (name: string): string => (name.startsWith("@") ? (name.split("/")[1] ?? name) : name);

/** The package a tool came from: `npm:@injaneity/pi-computer-use` reads as `pi-computer-use`, a local checkout as its folder. */
export const originOf = (tool: ToolSource): string => {
	const source = tool.sourceInfo?.source ?? "";
	if (source === "builtin") return "builtin";
	if (source === "sdk") return "sdk";

	if (source.startsWith("npm:")) return unscope(source.slice(4));

	const baseDir = tool.sourceInfo?.baseDir;
	if (baseDir) {
		const dir = baseDir.replace(/\/+$/, "").split("/").pop();
		if (dir) return dir;
	}

	const scoped = /node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(tool.sourceInfo?.path ?? "")?.[1];
	if (scoped) return unscope(scoped);
	return source ? unscope(source) : "extension";
};
