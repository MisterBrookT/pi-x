// @area tools @speed pr
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = fileURLToPath(new URL("../..", import.meta.url));
const sdk = process.env.PI_TEST_SDK ?? "@earendil-works/pi-coding-agent";

test("Pi discovers every declared extension without the Phi app", async t => {
	const { DefaultPackageManager, SettingsManager } = await import(sdk);
	const agentDir = await mkdtemp(join(tmpdir(), "pi-extensions-"));
	t.after(() => rm(agentDir, { recursive: true, force: true }));
	const manager = new DefaultPackageManager({ cwd: agentDir, agentDir, settingsManager: SettingsManager.inMemory() });
	const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
	const { extensions } = await manager.resolveExtensionSources([root], { temporary: true });
	assert.deepEqual(extensions.map(entry => entry.path).sort(), manifest.pi.extensions.map(path => resolve(root, path)).sort());
});

test("job and subagents work independently and Pi loads the package as a whole", async t => {
	const { DefaultResourceLoader, SettingsManager } = await import(sdk);
	const agentDir = await mkdtemp(join(tmpdir(), "pi-extension-load-"));
	t.after(() => rm(agentDir, { recursive: true, force: true }));
	const { pi } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
	const all = pi.extensions.map(path => resolve(root, path));
	const single = name => [join(root, "plugins", name, "index.ts")];
	for (const paths of [single("job"), single("subagents"), all]) {
		const loader = new DefaultResourceLoader({
			cwd: agentDir, agentDir, settingsManager: SettingsManager.inMemory(), noExtensions: true,
			additionalExtensionPaths: paths,
		});
		await loader.reload();
		const { extensions, errors } = loader.getExtensions();
		assert.deepEqual(errors, []);
		assert.equal(extensions.length, paths.length);
	}
});

test("the standalone install does not bring in Phi", async () => {
	const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
	for (const field of ["dependencies", "optionalDependencies", "peerDependencies", "devDependencies"]) {
		assert.equal(manifest[field]?.["@brooktang/pi-x"], undefined, `${field} must not install Phi`);
	}
});
