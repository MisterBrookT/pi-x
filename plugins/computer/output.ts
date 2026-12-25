import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const MODEL_TEXT_MAX_BYTES = 48 * 1024;
const MODEL_TEXT_MAX_LINES = 2_000;
const MODEL_PREVIEW_BYTES = 16 * 1024;

let directory: string | undefined;
let nextId = 1;

function boundedPrefix(value: string, maxBytes: number, maxLines: number): string {
	const bytes = Buffer.from(value.split("\n", maxLines).join("\n"));
	let end = Math.min(bytes.length, maxBytes);
	while (end > 0 && end < bytes.length && (bytes[end] & 0xc0) === 0x80) end -= 1;
	return bytes.toString("utf8", 0, end);
}

/** A script's own result, cut for the model only: the script worked with whole values, and the whole text stays in a file. */
export function boundScriptResult(text: string): { text: string; cut: boolean } {
	const total = Buffer.byteLength(text);
	if (total <= MODEL_TEXT_MAX_BYTES && text.split("\n").length <= MODEL_TEXT_MAX_LINES) return { text, cut: false };
	directory ??= mkdtempSync(path.join(os.tmpdir(), "pi-computer-use-output-"));
	const file = path.join(directory, `${nextId++}.txt`), preview = boundedPrefix(text, MODEL_PREVIEW_BYTES, MODEL_TEXT_MAX_LINES);
	writeFileSync(file, text, { mode: 0o600 });
	return { cut: true, text: `${preview}\n\nresult cut: ${Buffer.byteLength(preview)} of ${total} bytes shown; whole text: ${file}. Return only the fields you need.` };
}

export function clearStoredOutputs(): void {
	if (directory) {
		try { rmSync(directory, { recursive: true, force: true }); } catch { /* best-effort session cleanup */ }
	}
	directory = undefined;
}
