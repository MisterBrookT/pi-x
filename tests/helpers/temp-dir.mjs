import { lstatSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";

/** The creating test or file owns this directory, even if it later changes PHI_HOME. */
export function tempDir(prefix) {
	const dir = mkdtempSync(join(realpathSync(tmpdir()), prefix));
	const original = lstatSync(dir, { bigint: true });
	after(() => {
		const current = lstatSync(dir, { bigint: true, throwIfNoEntry: false });
		if (current?.isDirectory() && current.dev === original.dev && current.ino === original.ino)
			rmSync(dir, { recursive: true, force: true });
	});
	return dir;
}
