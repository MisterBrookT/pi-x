// A second node:test reporter (runFiles, scripts/test-run.mjs, when PHI_SKIPS_FILE is set): one JSON line per test, {file, name,
// skip}, to its own destination. The runner prints dots only, so a test that skipped itself showed nowhere.
export default async function* skips(events) {
	for await (const { type, data } of events) if ((type === "test:pass" || type === "test:fail") && data.details?.type !== "suite" && data.file)
		yield JSON.stringify({ file: data.file, name: data.name, ...(data.skip !== undefined ? { skip: data.skip || true } : {}) }) + "\n";
}
