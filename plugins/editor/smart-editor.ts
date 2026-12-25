import { existsSync, readFileSync, statSync } from "node:fs";
import { extname } from "node:path";
import { imageSizeOf } from "../shared/image-size.ts";

const IMAGE_EXTENSIONS = new Set([
	".png",
	".jpg",
	".jpeg",
	".gif",
	".webp",
	".bmp",
]);

export interface ImageReference {
	id: number;
	path: string;
	label: string;
}

/** Return the marker to continue after inserting a newline, or undefined for ordinary text. */
export function continuedListMarker(
	line: string,
	cursorColumn = line.length,
): string | undefined {
	const beforeCursor = line.slice(0, cursorColumn);
	const ordered = beforeCursor.match(/^(\s*)(\d+)([.)])\s+(.*)$/);
	if (ordered) return `${ordered[1]}${Number(ordered[2]) + 1}${ordered[3]} `;

	const bullet = beforeCursor.match(/^(\s*)([-*+])\s+(.*)$/);
	if (bullet) return `${bullet[1]}${bullet[2]} `;

	return undefined;
}

/** Detect an image by the pasted value, independent of terminal-specific path conventions. */
export function pastedImagePath(text: string): string | undefined {
	const path = text.trim();
	if (
		!path ||
		path.includes("\n") ||
		!IMAGE_EXTENSIONS.has(extname(path).toLowerCase())
	)
		return undefined;
	try {
		if (existsSync(path) && statSync(path).isFile()) return path;
	} catch {
		// The clipboard's temporary file may disappear while it is inspected.
	}
	return undefined;
}

export function createImageLabel(id: number, path: string): string {
	const dimensions = readImageDimensions(path);
	const size = dimensions
		? `${dimensions.width}×${dimensions.height}`
		: extname(path).slice(1).toUpperCase();
	return `▣ image ${id}  ${size || "file"}`;
}

export function expandSmartMarkers(
	text: string,
	images: ReadonlyMap<number, ImageReference>,
): string {
	let expanded = text;
	for (const image of images.values())
		expanded = expanded.replaceAll(image.label, image.path);
	return expanded;
}

function readImageDimensions(path: string): { width: number; height: number } | undefined {
	try { return imageSizeOf(readFileSync(path, "base64")); } catch { return undefined; } // gone or unreadable
}
