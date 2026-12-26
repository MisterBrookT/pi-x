import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { EXTRA } from "../../plugins/phi-anthropic/index.ts";

/** Every Claude model a Pi knows, read from its own files (not through our reader), plus ours: a new model never makes this red, a
 * missing one does. Dated ids (claude-opus-4-5-20251101) are second names we leave out. `from`: a file of that Pi. */
export async function claudeModelsOf(from) {
  const file = join(dirname(findPackageJSON("@earendil-works/pi-ai", from)), "dist/providers/data/anthropic.json");
  const groups = Object.values(JSON.parse(await readFile(file, "utf8")));
  const chat = groups.flatMap(g => Object.entries(g)).filter(([key]) => key.startsWith("chat:")).map(([, m]) => m.id).filter(id => id.startsWith("claude-") && !/-\d{8}$/.test(id));
  assert.ok(chat.length > 5, `the catalog was read: ${file}`);
  return [...new Set([...chat, ...EXTRA.map(m => m.id)])].sort();
}
