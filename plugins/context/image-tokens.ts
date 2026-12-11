// learn 11-15: screenshots read into the session were counted as base64 text (252k chars, about 68k "tokens" each), so
// /context said 145k while the footer said 24k. Providers bill an image by its pixels: about w*h/750 tokens, capped near
// 1.6k (the long side is scaled down). Here an image block costs that, and pages show it as "[image WxH, ~N tok]".

const IMAGE_TOKEN_CAP = 1600;

/** Width and height from the first bytes of a PNG, GIF, WebP or JPEG (base64). Undefined when unknown. */
export function imageSize(b64: string): { w: number; h: number } | undefined {
	let buf: Buffer;
	try { buf = Buffer.from(b64.slice(0, 200_000), "base64"); } catch { return undefined; }
	if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
	if (buf.length > 10 && buf.toString("ascii", 0, 3) === "GIF") return { w: buf.readUInt16LE(6), h: buf.readUInt16LE(8) };
	if (buf.length > 30 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
		const kind = buf.toString("ascii", 12, 16);
		if (kind === "VP8X") return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) };
		if (kind === "VP8L") { const b = buf.readUInt32LE(21); return { w: (b & 0x3fff) + 1, h: ((b >> 14) & 0x3fff) + 1 }; }
		if (kind === "VP8 ") return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
	}
	if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
		for (let i = 2; i + 9 < buf.length;) {
			if (buf[i] !== 0xff) { i += 1; continue; }
			const m = buf[i + 1], len = buf.readUInt16BE(i + 2);
			if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5) };
			i += 2 + len;
		}
	}
	return undefined;
}

export const isImagePart = (part: unknown): part is { type: "image"; data: string; mimeType?: string } =>
	!!part && typeof part === "object" && (part as { type?: unknown }).type === "image" && typeof (part as { data?: unknown }).data === "string";

/** About what a provider bills for one image: w*h/750, capped. Unknown size counts as the cap. */
export function imageTokens(part: { data: string }): number {
	const s = imageSize(part.data);
	return s && s.w > 0 && s.h > 0 ? Math.min(IMAGE_TOKEN_CAP, Math.ceil((s.w * s.h) / 750)) : IMAGE_TOKEN_CAP;
}

/** The line a page shows instead of the base64. */
export function imageLabel(part: { data: string; mimeType?: string }): string {
	const s = imageSize(part.data);
	return `[image ${s ? `${s.w}x${s.h}` : part.mimeType ?? "unknown size"}, ~${imageTokens(part)} tok]`;
}
