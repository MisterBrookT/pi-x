// @area chat @speed commit
// brook 11-17 ~14:20: "our chatboard, what is it right now? current active only have phi and 4u and kestrel, right?
// I see much about mango, so maybe something error here. Only active needed. If need check old one, maybe another
// command like --all."
// Default board: top-level named sessions that are live and recently active; subagent children fold into a count
// under their parent; unnamed folder-named sessions only when recently active. all=true lists every live session.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
const chat = await jiti.import("../../plugins/chat/chat.ts");

const H = 3600_000, now = 1_800_000_000_000;
const put = (root, p) => { mkdirSync(join(root, p.name), { recursive: true }); writeFileSync(join(root, p.name, "me.json"), JSON.stringify({ cwd: "/x", pid: process.pid, status: "idle", doing: "", ...p })); };

test("default board: active named sessions, workers as a count under the parent; all=true lists everything", () => {
  const root = mkdtempSync(join(tmpdir(), "chat-active-"));
  put(root, { name: "learn", session: "pix-learn", status: "busy", at: now - 2 * H });               // fixed name (12-14: learn; 4u is gone)
  put(root, { name: "phi", session: "s-phi", chosen: true, at: now - 5 * 60_000 });
  put(root, { name: "news-infra", session: "s-ni", chosen: true, status: "busy", at: now - 3 * H });
  put(root, { name: "kaji", session: "s-k", chosen: true, at: now - 30 * 24 * H });           // named, idle for weeks
  put(root, { name: "mango", session: "s-m1", status: "busy", at: now - 2 * H });            // unnamed, stale
  put(root, { name: "mango-2", session: "s-m2", at: now - 5 * 60_000 });                    // unnamed, recent
  for (let i = 0; i < 3; i++) put(root, { name: `worker-a${i}`, session: `w${i}`, chosen: true, parent: "pix-learn", status: "busy", at: now });
  put(root, { name: "worker-b", session: "wb", chosen: true, parent: "s-ni", status: "busy", at: now });
  put(root, { name: "worker-legacy-old", session: "wl", chosen: true, status: "busy", at: now });  // joined before parent was recorded

  const rows = chat.activeBoard(root, now);
  assert.deepEqual(rows.map(r => r.name), ["learn", "mango-2", "news-infra", "phi"]);
  assert.equal(rows.find(r => r.name === "learn").workers, 3);
  assert.equal(rows.find(r => r.name === "news-infra").workers, 1);
  assert.equal(rows.find(r => r.name === "phi").workers ?? 0, 0);
  assert.equal(chat.board(root).length, 11, "board() (all) still lists every live session");
});

test("board by group (brook 12-14): each meta with the sessions it leads, then the ungrouped", () => {
  const P = (name, session) => ({ name, session, cwd: "/x", pid: 1, at: now });
  const rows = [P("ML", "s-ml"), P("kestrel", "s-k"), P("phi", "s-phi"), P("misc", "s-misc")];
  const parts = chat.groupedBoard(rows, [{ id: "s-ml", members: ["s-k"] }, { id: "s-gone", members: ["s-none"] }, { id: "s-tool", members: ["s-phi"] }]);
  assert.deepEqual(parts.map(g => [g.lead?.name, g.members.map(m => m.name)]), [["ML", ["kestrel"]], [undefined, ["phi", "misc"]]]);
  assert.deepEqual(chat.groupedBoard(rows, []).map(g => g.members.length), [4]);
});

// brook 12-16: the desk sits above the metas, so the board shows each meta group under the desk's, indented once.
test("board by group with a desk: the desk first, each meta's group after it one level deeper, then the ungrouped", () => {
  const P = (name, session) => ({ name, session, cwd: "/x", pid: 1, at: now });
  const rows = [P("desk", "s-d"), P("ML", "s-ml"), P("kestrel", "s-k"), P("tools", "s-t"), P("phi", "s-phi"), P("misc", "s-misc")];
  const parts = chat.groupedBoard(rows, [{ id: "s-d", members: ["s-ml", "s-t"] }, { id: "s-ml", members: ["s-k"] }, { id: "s-t", members: ["s-phi"] }]);
  assert.deepEqual(parts.map(g => [g.lead?.name, g.members.map(m => m.name), g.depth]), [["desk", [], 0], ["ML", ["kestrel"], 1], ["tools", ["phi"], 1], [undefined, ["misc"], 0]]);
});
