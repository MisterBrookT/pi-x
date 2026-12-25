// The pixel size of an image, by pi-tui's reader. The kind comes from the first bytes: a name or a stated type can be wrong.
import { getImageDimensions } from "@earendil-works/pi-tui";

const KINDS: [string, string][] = [["iVBORw0KGgo", "image/png"], ["/9j/", "image/jpeg"], ["R0lGOD", "image/gif"], ["UklGR", "image/webp"]];

/** Undefined when it is no PNG, JPEG, GIF or WebP, or is cut short. */
export function imageSizeOf(base64: string): { width: number; height: number } | undefined {
	const kind = KINDS.find(([start]) => base64.startsWith(start))?.[1], d = kind && getImageDimensions(base64, kind);
	return d ? { width: d.widthPx, height: d.heightPx } : undefined;
}
