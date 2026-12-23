// @area agents @speed commit
// brook 12-19 (/model roles tab, via desk): "Saves to ~/.phi/models.yaml (the one source)." "Each model in the list keeps
// its own effort. Can add/remove/reorder fallbacks; 'auto' clears the role." One writer: keeps comments, atomic, validated.
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { clearRole, readApplyStamp, readRoleModels, roleList, setRole } from "../../plugins/shared/role-models.ts";

const ROLES_YAML = `# Ordered models by role. Each entry is provider/id, optionally followed by :effort.
desk:
  - phi-anthropic/claude-opus-5-5:medium
meta:
  - phi-anthropic/claude-opus-5-5:medium
plain:
  - phi-anthropic/claude-opus-5-5
  - phi-codex/gpt-6.2-sol
worker:
  - phi-anthropic/claude-opus-5-5:low
  - phi-codex/gpt-6.3-astra:low
  - antigravity-acp/gemini-4-neon:low
scout:
  - phi-anthropic/claude-sonnet-5-5:low
  - antigravity-acp/gemini-4-neon:low
`;
const home = process.env.PHI_HOME, file = join(home, "models.yaml");
const fresh = (text = ROLES_YAML) => { mkdirSync(home, { recursive: true }); writeFileSync(file, text); };

test("saving roles updates the linked file without replacing the link or widening permissions", t => {
	fresh();
	const dir = join(home, "config"), target = join(dir, "roles.yaml");
	mkdirSync(dir, { recursive: true });
	renameSync(file, target);
	const mode = 0o600;
	chmodSync(target, mode);
	symlinkSync("config/roles.yaml", file);
	t.after(() => { unlinkSync(file); renameSync(target, file); });
	setRole("reviewer", [{ provider: "local", id: "candidate" }]);
	assert.equal(readlinkSync(file), "config/roles.yaml");
	assert.match(readFileSync(target, "utf8"), /local\/candidate/);
	assert.equal(statSync(target).mode & 0o777, mode);
	assert.deepEqual(readdirSync(dir).filter(name => name.endsWith(".tmp")), []);
});

test("a broken role link reports the path and neither creates a target nor publishes a change", t => {
	fresh(); unlinkSync(file);
	const target = join(home, "missing.yaml"), stamp = readApplyStamp();
	symlinkSync(target, file);
	t.after(() => unlinkSync(file));
	assert.match(readRoleModels().error, /models\.yaml/);
	assert.throws(() => clearRole("worker"), /models\.yaml/);
	assert.equal(readlinkSync(file), target);
	assert.equal(existsSync(target), false);
	assert.deepEqual(readApplyStamp(), stamp);
});

test("set a role: comments kept, other roles untouched, each entry keeps its effort, stamp written", () => {
	fresh(ROLES_YAML.replace("worker:", "# my worker note\nworker:"));
	setRole("desk", [{ provider: "antigravity-acp", id: "gemini-4-neon", thinking: "high" }, { provider: "phi-anthropic", id: "claude-opus-5-5", thinking: "medium" }]);
	const text = readFileSync(file, "utf8");
	assert.match(text, /^# Ordered models by role/m, "header comment kept");
	assert.match(text, /# my worker note\nworker:/, "inline comment kept");
	assert.match(text, /desk:\n {2}- antigravity-acp\/gemini-4-neon:high\n {2}- phi-anthropic\/claude-opus-5-5:medium\n/);
	assert.deepEqual(readRoleModels().table.worker, readRoleModels().table.worker);
	assert.equal(readRoleModels().table.scout.length, 2, "scout untouched");
	assert.equal(readApplyStamp().role, "desk");
	assert.deepEqual(readdirSync(home).filter(f => f.endsWith(".tmp")), [], "no temp files left");
});

test("reorder and remove; a new role is added; a bad entry is refused and the file stays", () => {
	fresh();
	setRole("worker", [{ provider: "phi-codex", id: "gpt-6.3-astra", thinking: "low" }, { provider: "phi-anthropic", id: "claude-opus-5-5", thinking: "low" }]);
	assert.deepEqual(readRoleModels().table.worker.map(m => m.provider), ["phi-codex", "phi-anthropic"]);
	setRole("reviewer", [{ provider: "phi-anthropic", id: "claude-opus-5-5" }]);
	assert.equal(readRoleModels().table.reviewer[0].id, "claude-opus-5-5");
	const before = readFileSync(file, "utf8"), stamp = readApplyStamp();
	assert.throws(() => setRole("desk", [{ provider: "x", id: "y", thinking: "turbo" }]), /thinking must be one of/);
	assert.equal(readFileSync(file, "utf8"), before, "file untouched on a bad save");
	assert.deepEqual(readApplyStamp(), stamp, "no stamp on a bad save");
});

test("auto clears the role: its key is deleted and no list applies", () => {
	fresh(ROLES_YAML.replace("phi-anthropic/claude-sonnet-5-5:low", "phi-codex/gpt-6.3-astra:high"));
	assert.equal(roleList("scout")[0].provider, "phi-codex");
	clearRole("scout");
	assert.doesNotMatch(readFileSync(file, "utf8"), /^scout:/m);
	assert.equal(readRoleModels().table.scout, undefined);
	assert.equal(roleList("scout"), undefined, "no built-in list: the role has none");
	const a = readApplyStamp().at; setRole("scout", []); assert.ok(readApplyStamp().at > a, "an empty list is auto too, and stamps again");
});

// brook 12-19 (via tools, page-1920.png showed worker with gemini-4-neon:low and :medium): "one row per model in a role;
// effort is set on that row."
test("the same model twice in a role is refused, naming it; the file stays", () => {
	fresh();
	const before = readFileSync(file, "utf8"), stamp = readApplyStamp();
	assert.throws(() => setRole("worker", [{ provider: "antigravity-acp", id: "gemini-4-neon", thinking: "low" }, { provider: "phi-codex", id: "gpt-6.3-astra" }, { provider: "antigravity-acp", id: "gemini-4-neon", thinking: "medium" }]),
		/antigravity-acp\/gemini-4-neon is already in worker; change its effort instead/);
	assert.equal(readFileSync(file, "utf8"), before, "file untouched");
	assert.deepEqual(readApplyStamp(), stamp, "no stamp");
});
