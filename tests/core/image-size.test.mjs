// @area ui-mac @speed commit
// tools 2026-12-26 (audit #8): three own size readers, each wrong somewhere: a pasted WebP showed no size, and a photo with
// much metadata before its size counted as unknown in /context. Rule: one reader (pi-tui's), the kind read from the bytes.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createImageLabel } from "../../plugins/editor/smart-editor.ts";
import { imageLabel } from "../../plugins/context/image-tokens.ts";
import { imageSize } from "../../plugins/image-gen/generate.ts";

const WEBP = "UklGRiQAAABXRUJQVlA4TBcAAAAvJIAWAAfQhCY0of8BICH8f69F9D8tAgA=";
const JPEG = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDACgcHiMeGSgjISMtKygwPGRBPDc3PHtYXUlkkYCZlo+AjIqgtObDoKrarYqMyP/L2u71////m8H////6/+b9//j/2wBDASstLTw1PHZBQXb4pYyl+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj/wAARCABbACUDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDHooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigD/9k=";
const file = (name, b64) => { const p = join(mkdtempSync(join(tmpdir(), "img-")), name); writeFileSync(p, Buffer.from(b64, "base64")); return p; };

test("a WebP has its size in the editor, /context and image-gen, also under a wrong extension or type", () => {
	assert.equal(createImageLabel(1, file("a.webp", WEBP)), "▣ image 1  37×91");
	assert.equal(createImageLabel(1, file("a.png", WEBP)), "▣ image 1  37×91");
	assert.match(imageLabel({ data: WEBP, mimeType: "image/png" }), /37x91/);
	assert.deepEqual(imageSize(file("a.webp", WEBP)), { width: 37, height: 91 });
});

test("a JPEG with 260 KB of metadata before its size still has one", () => {
	const b = Buffer.from(JPEG, "base64"), block = Buffer.alloc(65_537); block.writeUInt16BE(0xffe2, 0); block.writeUInt16BE(65_535, 2);
	assert.match(imageLabel({ data: Buffer.concat([b.subarray(0, 2), block, block, block, block, b.subarray(2)]).toString("base64") }), /37x91/);
});

test("no image, or a file that is gone: no size, no error", () => {
	assert.equal(createImageLabel(2, file("a.png", "bm90IGFuIGltYWdl")), "▣ image 2  PNG");
	assert.equal(createImageLabel(3, "/nope.png"), "▣ image 3  PNG");
	assert.match(imageLabel({ data: "bm90IGFuIGltYWdl", mimeType: "image/png" }), /\[image image\/png, ~1600 tok\]/);
});
