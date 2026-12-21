# Agents and workflows (design, brook 12-13)

Status: steps 1-4 are built (`plugins/agents/`; the roles and workflows are private config in the Pi agent dir, `agents.config.ts` and `workflows.config.ts`, not packaged; with no config the only role is plain `pi` and there are no workflows): roles, the engine, the hub
running subagents, and `/run`, the `run` tool and the palette's "Run workflow…". Workflows are opt-in: config
`agents.workflows` (default off). Off = `/run` and `run` say "workflows are off", the hub starts no run machinery, and the
`subagent` tool is pi-subagents exactly as before (brook 12-14: no rerouting, no `single` backend yet).
Research behind it: `refer/*/notes.md` (t3code, pi-subagents, Claude Code subagents, OpenAI Agents/Codex, XState, LangGraph,
Temporal, Step Functions, TLA+). The TLA+ sketch in `refer/tla/` already checks with TLC.

## What brook decided

- **Agent roles** live in `agents.config.ts` in the Pi agent dir (`$PI_CODING_AGENT_DIR`, default `~/.pi/agent`; prompts under `roles/prompts/`): prompt, tools, skills, model. The one built-in role is plain pi (`pi: {}`).
- **Workflows** live in a separate `workflows.config.ts` in the same dir: states, which role runs each state, where each state goes next.
  The engine is general (loops, n parallel workers, branches, round limits); recipes are just config.
- **Code moves a workflow**, never a model. The session that starts it picks which workflow and with what goal.
- **Groups are not configured**: a group is a meta session plus the sessions it started or adopted (the parent link, phi #292).
- **Todos stay each agent's own.** Progress shows in the session strip, the inspector and a board.
- **No 4u session** (brook 12-14): each meta session leads its area (4u handed its ML work to `ml`). The 4u daemon
  (mail and chat reading), the 4u list and its page stay; a prompt from the list goes to a meta session (below).
- **TLA+ proves the engine**: every run ends, nothing hangs, no agent is left running.
- **Our own code.** No pi-subagents runtime, no workflow library.
- **Agents are normal pi sessions** in today's chat page. Terminal and magic tabs come later.
- **With no workflow, nothing changes**: every session is plain pi, as today.

## The parts

```mermaid
flowchart LR
  B[brook / a session] -- "run(workflow, goal)" --> E
  subgraph hub["phi hub (long-lived, owns every run)"]
    E["engine: decide(state, event) -> events + effects"] --> L[(runs/&lt;id&gt;.jsonl)]
    E --> X[effects: start / prompt / stop a pi session]
  end
  X --> S1[pi session: role researcher]
  X --> S2[pi session: role worker x n]
  S1 & S2 -- "finish(token, result) / heartbeat / exit" --> E
  T[timer: deadlines] --> E
  L --> V[strip, inspector, board]
```

1. **The hub owns every run.** It already outlives sessions and releases. A session ending, a parent ending, or a
   `/reload` kills nothing below it (the bug that lost a worker on 12-13). Watchers read runs from the hub over HTTP,
   never from tmux, pid files or `$TMPDIR`.
2. **The engine is a pure function** `decide(state, event) -> { events, effects }` with no I/O (t3code). Events go to an
   append-only `~/.phi/runs/<id>.jsonl`; the run's state is a replay of it (Temporal). Effects run after the events are
   written, so a crash between the two replays safely.
3. **Agents run as plain pi sessions**, started with `launchPi` (phi-personal `core/launch.ts`) with `PHI_AGENT=<role>`
   and `PHI_RUN=<run>:<state>:<token>`. The `agents` extension applies the role (prompt, tools, model) at session start.
   The session's parent is the session that started the run, so it shows under it.
4. **An agent reports through one tool**, `finish(result)`, whose shape is the state's `result` schema. The token ties
   the report to one state in one round; a report with an old token is ignored (Step Functions' task token). A result
   that does not match the schema gets 2 correction prompts, then counts as `failed`.
5. **Silence is an event.** Each agent state has a run timeout and an idle (heartbeat) timeout; the session's own
   activity is the heartbeat. A session that exits, crashes or goes quiet becomes `timeout` or `crashed`. Deadlines are
   absolute times in the log, re-armed after a hub restart.
6. **On a hub restart** the engine replays each open run and reattaches to its live sessions by id; it never starts a
   finished state again.

## agents.config.ts

The example below is the shape of the file in the agent dir (a plain `export default { ... }`); the repo ships none of it.

```ts
export default {
  pi: {},                                            // plain pi: pi's own prompt, every tool
  meta: { prompt: "./roles/prompts/meta.md", promptMode: "append" }, // pi's prompt + meta.md, every tool
  researcher: { prompt: "./roles/prompts/researcher.md", tools: ["read", "bash", "web_search", "fetch_content"] },
  worker:     { prompt: "./roles/prompts/worker.md",     tools: ["read", "bash", "edit", "write"], worktree: true },
  reviewer:   { prompt: "./roles/prompts/reviewer.md",   tools: ["read", "bash"], model: "inherit" },
};
```

- Fields: `prompt` (file or inline; omitted = pi's own), `promptMode: "replace" | "append"`, `tools` (allowlist;
  omitted = all), `skills`, `model` (or `inherit`), `thinking`, `maxTurns`, `worktree`.
- A role can only narrow what an agent may do. Account, sandbox and approvals always come from the session that
  started the run (Codex's rule).
- meta is just a role. Starting one: `PHI_AGENT=meta pi`, or `/session meta` (same as `/agent meta`) in a running session; `/session pi` makes it plain again.

## workflows.config.ts

```ts
import { defineWorkflows } from "@phi/agents";

export default defineWorkflows({
  build: {
    start: "research",
    states: {
      research: { agent: "researcher", result: { tasks: "string[]" }, next: "work" },
      work: {
        fanout: { agent: "worker", over: "tasks", maxConcurrency: 2, tolerate: 0 },
        result: { summary: "string", pr: "number?" },
        next: "review",
      },
      review: {
        agent: "reviewer",
        result: { ok: "boolean", redo: "string[]", notes: "string" },
        choose: [{ if: "ok", go: "done" }, { else: "work", only: "redo", maxRounds: 3 }],
      },
      done: { end: "done" },
    },
    defaults: { timeout: "2h", idle: "20m", catch: "ask" },  // catch: any unhandled error goes to brook
  },
});
```

- **State kinds** (a closed set, so the TLA+ translation stays mechanical):
  `agent` (one session), `fanout` (n sessions, n from a result field, at most `maxConcurrency` at once,
  `tolerate` = failures allowed), `run` (a deterministic check, see below), `choose` (branch on the result, no agent), `ask` (waits for brook, with a timeout),
  `end` (`done`, `failed` or `partial`).
- **`run` state** (brook 12-20): `run: ["node", "/abs/check.mjs", "--x", "{{goal.X}}"]` is an argv from the workflow file,
  run without a shell in the run's cwd with the state's `timeout`. Each element is a template rendered to exactly one
  argument, so goal or result text never becomes shell syntax. Its stdout, parsed as JSON, is its result (`choose` branches
  on it; `result` schema checks it). Exit != 0 is `failed`, bad JSON is `bad_result`, a timeout is `timeout`: retried, then
  `catch`, like an agent's errors (the reason goes in the run log as a `rejected` hub line). No `idle`. On a hub restart a
  running check runs again. In TLA+ it is a one-slot state like `agent`. Why a state kind and not a check field on an agent
  state: a check is its own step with its own result, branch and round limit, and `choose` already routes on results; a
  state keeps the graph, lint and TLA+ uniform. A model-reported number is never the check.
- **Goal parts** (brook 12-20): `{{goal.Name}}` reads a named part of the goal: `Name: value`, where `Name` is one
  of Paper, Build, Pages, Venue, Fixed, Aim (values.ts GOAL_PARTS), at the start, at a line start, or after ". "; the value
  runs to the next part (a trailing `.` dropped), so "Note: ..." inside a part stays in it.
  Parts are optional; a missing one renders empty, so a plain goal still works.
- **Every back-edge carries `maxRounds`.** Running out goes to `partial`, or to the edge's `outOfRounds` state (e.g. an
  ask, so brook decides), never loops again.
- **Every agent state has `timeout` and `idle`** (from `defaults` when not set) and handles the built-in errors
  `timeout`, `idle`, `crashed`, `failed`, `bad_result` with `retry` then `catch`. Unhandled = a config error.
- **A fan-out keeps finished results.** A redo round restarts only the tasks the reviewer named (`only: "redo"`).
- **Prompts for each state** are built from the run goal plus earlier results (`{{goal}}`, `{{research.tasks}}`), plain
  templates, no code in config. Values read as text: a list as `- x` lines, an object as `key: value` lines, and a
  fan-out's whole result (`{{review}}`) as every item's result under `### <item>`, so each debater sees all peers.
- **paper-panel** (brook 12-20): `aspects` (chair picks 3-4 lenses) -> `review` (one reviewer per lens) -> `debate`
  (same lenses, each sees every review) -> `chair` (ok -> done, else `improve`; 3 rounds, then `stuck` asks brook) ->
  `improve` (the editor edits the paper repo in place and commits on its branch; no worktree, no push) -> `pages` (a `run`
  state: `scripts/paper-pages.mjs` (private config, in the agent dir) builds the paper, reads each page with pdftotext, and finds where the body ends: the
  first heading naming an end marker; one at a page's top means the body ended on the page before) -> `review` when
  within the limit, else back to `improve` with the real numbers (3 rounds, then `stuck`). Start it from a session whose
  cwd is the paper repo:
  `/run paper-panel Paper: <dir or main.tex>. Build: latexmk -pdf main.tex. Pages: body <= 8, ends before Limitations|References. Venue: <venue>. Fixed: <owner decisions>. Aim: <what to aim for>`
  Every part is optional. No `Pages:` = the check passes unchecked; no `Build:` = it reads the existing PDF. `Fixed:` is
  shown to chair, reviewers, debaters and editor as a must-not-change list: a reviewer may not count it as a flaw, the
  editor must not touch it, and the chair reads the editor's commit (`git show`) and rejects a round that changed one.
- One global cap: at most 2 workflow sessions run at once on this Mac (16 GB); the rest queue.

## Checks

| Check | When | What it proves |
|---|---|---|
| Config lint (TypeScript, plain test) | commit | every role named exists; every state reaches an `end`; every back-edge has `maxRounds`; every agent state has timeouts and handles every error; no unreachable state |
| Engine unit tests (`decide` is pure) | commit | each transition, replay of a log gives the same state, stale tokens ignored |
| TLA+, generated per workflow from the config | nightly | `Termination` (every run ends, agents may crash or hang), `NoOrphans` (no session running when a run ends), `EndsStay`; a twin spec with timers off must fail, so CI shows the timeouts do the work |
| One real run end to end | PR of the engine | a `build` run on a small phi task, with a worker killed mid-run |

TLC runs with Homebrew's OpenJDK (`/opt/homebrew/opt/openjdk@21`) and `tla2tools.jar`; `/usr/bin/java` is a stub.

## What brook sees

- **Session strip:** the run's state next to `todo 3/9`, e.g. `build: review 2/3`.
- **Inspector:** for the selected session, its role, run, state and result; for a meta session, its group.
- **Board:** every group (meta session + its sessions), each session's todos and status, each run's current state,
  and a "needs you" list (`ask` states and failed runs), answered with one click.

## Build order (each a small PR, tests first)

1. `@phi/agents` types + `agents.config.ts` + the `agents` extension (roles applied at session start; `/agent`).
2. Engine core: `decide`, the run log, config lint, unit tests, the TLA+ generator + TLC in the nightly.
3. The hub side: run store, effects through `launchPi`, `finish`/heartbeat routes, deadlines, restart replay.
4. The `run` tool; first real `build` run on a phi task.
5. Strip, inspector, board.
6. Retire pi-subagents once nothing uses it (move what we still need, delete the rest).

## Two tiers, the board, the sidebar (brook 12-13, round 2; meta 12-14)

Two tiers: **meta sessions lead sessions; any session orchestrates its own subagents.**

| Tier | Kinds | What it means |
|---|---|---|
| **Session** | `pi` (plain), `meta` | Long-lived, owns an area or a repo. Its role is applied on start, `/reload` and resume. brook talks to any of them directly; by default he talks to a meta session. |
| **Subagent** | `researcher`, `scout`, `worker`, `reviewer`, ... | Short-lived, one task inside a session's repo, started by that session (`subagent` tool or a workflow). Ends with `finish` or its report. |

- **meta** (brook 12-14): an area session (ML, Tool, Learn) that leads the long-lived sessions of its area. `/session meta`
  sets it (the same as `/agent meta`, kept as a `phi-agent` entry); `/session pi` makes it plain again. Its prompt is pi's
  plus one shared `roles/prompts/meta.md` (private config) (from 4u's: protect brook's attention, keep sessions moving, decide what it can, bring
  only real decisions, short reports; no mail or chat inbox: the 4u daemon reads those onto the 4u list). The area is not in the prompt: it is the
  session's name (`{{session}}`) and its child sessions on the board (parent links). A Learn meta teaches (the `learn`
  skill) rather than manages. It keeps pi's full toolset and may start subagents. The hub's board makes a `meta` session
  a group head (phi `plugins/remote/hub/groups.ts`).
- **desk** (brook 12-16): one session above every meta, for brook's overall status talks. `/session desk` makes the
  current session the desk; there is exactly one (phi.db kv `desk`): a second `/session desk` takes it, the old desk
  goes back to plain pi at its next input or within 15 s (`plugins/agents/desk.ts`). Taking the desk sets the parent of
  every live meta with no parent (or the old desk as parent) to the desk through the hub's parent links (`POST
  /api/groups/parent`); a meta brook dragged elsewhere stays. The desk itself never has a parent (one started from another
  session's bash is cleared), and it places metas again on each tick, so one not yet on the hub is placed within 15 s. A session that becomes meta while a desk exists goes under
  it. Its prompt (`roles/prompts/desk.md`, private config) reads every meta's state live (hub `/api/groups`, the chat board, each meta's last
  report), answers brook's overall questions in one line per area, and passes work to the right meta; it does no repo
  work and starts no workers (no edit, write or subagent tools). Metas report up only when something needs brook or
  crosses areas. The board, the chat board and the sidebar show each meta's group under the desk.
- **Workers** (brook 12-14, from `/pulse`, now `/health agents`: workers spent 20k-token thinking turns at 200k context and up to 75% of their time
  waiting on CI and releases): never wait on CI or a release (open the PR with auto-merge via `pr` and finish, or do
  other work; a needed wait goes to `job`); print only failures from test runs (`agents/worker.md`; the workflow worker prompt is private config). Worker and scout subagents take their model and thinking from `~/.phi/models.yaml`; with no `:thinking` they think `low` (`knobs.subagents.thinking`, `same` = the
  parent's); the workflow `worker` role sets `thinking: "low"`.
- **Messages and names** (brook 12-15, coordination review 2a-2g): every chat message has one shape, set once in the
  chat tool's description (`<kind>: <one line>`, kind = done | ask | blocked | fyi | decision, at most 5 more lines,
  longer in a file); the delivered footer is `(reply: chat send to="<from>")`. Workers report `done:`/`blocked:` that
  way; scouts lead with the answer. A meta session's briefs use the template in the meta prompt (private config) (name, task, owns,
  done + check, report, not alone). A session takes its task name: `pi --name <task-name>`, or the brief's `name:`
  line; a subagent shows as `<parent>/<task-name>` (`tools/kaji-quota`). The board (`plugins/chat/chat.ts` `taskName`)
  never uses a prompt's first words: names over 24 chars are cut at a word boundary, prompt-like ones (`you-are-…`,
  `read-…`, `worker-…`) become a short slug of the task's words.
- A role's tier (`tier: "session" | "subagent"`) is not a config field; it is the role's use.
- **Workflows run inside a session**, with that session's subagents: `/run <workflow> <goal>`, the palette's
  "Run workflow…", or because the session's meta session asked by message.
- **One mechanism for helpers**: the `subagent` tool becomes `run("single", { agent, goal })`, a one-state workflow.
  pi-subagents goes once nothing uses it.
- **The board is the one source of truth** (hub data): groups (a meta session and the sessions whose parent it is),
  sessions, running subagents, each run's state, todos, what waits on brook. The sidebar and the inspector only show it.
- **The sidebar is configurable in phi** (levels, row parts, sort and filter), shared by both pages, one code path;
  phi's default is today's list. phi-personal's `sidebar.config.ts` shows group -> sessions -> running subagents, with
  the run state on the row (`phi · build: review 2/3`). Finished subagents leave the sidebar; their results stay in the run.
- **Drag a session onto a group** in the sidebar to set its parent; a meta session can also adopt or start sessions.
- The inspector gets a **Board** tab: the selected group or session as a tree with roles, run states, todos, needs-you.

Build order (replaces the one above from step 3): 3 hub runs subagents (start, finish, heartbeat, deadlines, replay,
reattach); 4 `/run`, `run` tool, palette, `subagent` -> single, retire pi-subagents; 5 board data in the hub, then the
configurable sidebar (phi) + phi-personal's config + drag to group; 6 inspector Board tab; 7 one real `build` run in the
phi session with a subagent killed mid-run.

## How steps 3-4 are built (brook 12-14)

- **Run store:** `~/.phi/runs/<id>.jsonl`, the engine's events plus the hub's own lines (`hub`: run, start, session, ask,
  rejected), replayed with `engine.replay`. A `start` line is written with the events, before the session starts; the
  `session` line (pi session id, tmux name) before `tmux new-session`, so a hub that dies in between reattaches.
- **Sessions:** plain `pi` via `launchPi` (tmux branch) on the hub's own tmux socket `phi-agents` (`tmux -L phi-agents
  attach -t <run>-<token>` to watch one), `/bin/sh` with no user tmux config so the hub's env reaches pi unchanged.
  Env: `PHI_AGENT`, `PHI_RUN=<run>:<state>:<token>`, `PI_SESSION_ID=<parent>` (so it nests). No Pi session owns the tmux
  server: a parent's reload, restart or exit kills nothing. A `worktree: true` role gets `git worktree add` beside the repo.
- **Cap:** at most 2 subagent sessions at once across every run; the rest wait in order.
- **Reports:** the `finish` tool (only in a session started with `PHI_RUN`) posts `/api/agents/runs/<id>/finish`; a result
  off the schema is sent back twice for a correction (422), the third counts as `bad_result`. Heartbeat = the session
  busy in the hub's live list; a tmux session that is gone = `crashed`; a session that went idle without `finish` gets
  one nudge. Deadlines: one timer at the next absolute deadline from the log, re-armed after a restart.
- **Hub restart:** every open run is replayed, its running tokens reattached by session id, tokens that never got a
  session started; a token that has a session is never started again.
- **brook:** `ask` states and run ends go to the parent session as a quiet note, a push and an `agents` page event;
  answer with `/run answer <id> <option>` (or POST `/api/agents/runs/<id>/answer`).
- **Routes** (`plugins/agents/hub.ts`): `GET /api/agents/workflows` (with each `description`), `GET|POST /api/agents/runs`,
  `GET /api/agents/runs/<id>`, `POST .../finish|heartbeat|error|answer|cancel`. The phone relay forwards list, start,
  answer and cancel only.
- **Triggers:** `/run <workflow> <goal>` (`/run` lists; `status`, `answer`, `cancel`), the `run` tool (registered
  inactive; a role's allowlist turns it on, e.g. a role that lists `run`), "Run workflow…" in the palette (⌃⌥R) for the open session.

## The 4u list without a 4u session (brook 12-14)

The 4u session (`phi-foryou`) is gone; nothing starts it. The 4u daemon keeps reading mail and chats onto the 4u list, and
the list's page and strip stay. A prompt from the list (Reply now or Show on an ask, Do all, a multi-select answer, a
filtered batch brought back) goes, in this order (`plugins/foryou/route.ts`):

1. the meta session over the item's area: the item's line, source, adding session or intake sender, matched by name to a
   live session, then up the board's parents (brook's drag included) to its top meta session;
2. else the session brook has open (the page sends its id);
3. else nowhere: the hub answers 503 and the item stays on the list.

The `4u.md` rules card stays on the Memory page (brook edits it); no session loads it now.

## Sidebar (brook 12-14)

A meta session is its group, drawn once: its own row is the group's header (the base's `head: true` level), its sessions
indented under it, sessions in no group after every group. No todo on rows or the Board tab; the todo bar and the
inspector keep it. A session that comes back under a new id after `/reload` (no session file) keeps its links: the hub
moves them by pid, or by name and cwd once the old id is gone (base `relinkParents`).

## Open (decide later)

- What counts as finished per role beyond `finish` (e.g. a worker's PR open with CI green), and the meta session's
  periodic check.
- Board layout and what else it lists.
- Approvals before risky actions (merge, deploy, outbound messages).
