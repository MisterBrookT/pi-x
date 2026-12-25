// learn 11-15: screenshots read into the session were counted as base64 text (252k chars, about 68k "tokens" each), so
// /context said 145k while the footer said 24k. Providers bill an image by its pixels: about w*h/750 tokens, capped near
// 1.6k (the long side is scaled down). Here an image block costs that, and pages show it as "[image WxH, ~N tok]".

import { imageSizeOf } from "../shared/image-size.ts";

const IMAGE_TOKEN_CAP = 1600;

export const isImagePart = (part: unknown): part is { type: "image"; data: string; mimeType?: string } =>
	!!part && typeof part === "object" && (part as { type?: unknown }).type === "image" && typeof (part as { data?: unknown }).data === "string";

/** About what a provider bills for one image: w*h/750, capped. Unknown size counts as the cap. */
export function imageTokens(part: { data: string }): number {
	const s = imageSizeOf(part.data);
	return s && s.width > 0 && s.height > 0 ? Math.min(IMAGE_TOKEN_CAP, Math.ceil((s.width * s.height) / 750)) : IMAGE_TOKEN_CAP;
}

/** The line a page shows instead of the base64. */
export function imageLabel(part: { data: string; mimeType?: string }): string {
	const s = imageSizeOf(part.data);
	return `[image ${s ? `${s.width}x${s.height}` : part.mimeType ?? "unknown size"}, ~${imageTokens(part)} tok]`;
}
