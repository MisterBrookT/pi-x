# agents

Agent roles and workflows (design: `docs/agents.md`). Built: steps 1-4 (roles, engine, checks, the hub running subagents, `/run`, the `run` tool, the palette entry). Workflows are opt-in: config `agents.workflows` (default off).

- **External config** (no code release, no Phi app needed): `$PI_CODING_AGENT_DIR` (default `~/.pi/agent`) `/agents.config.ts` and `/workflows.config.ts`, both optional, each `export default { name: {...} }` (plain objects; `node:` imports allowed). They are merged over the packaged ones by name (an external role or workflow replaces a packaged one of the same name; the packaged ones stay until they are removed on purpose). A role's `prompt: "./roles/prompts/x.md"` is read relative to the config file, each time it is used. Files are re-read on every load (keyed by their text), so an edit applies to the next `/agent`, `/run` or run start. A file that is there and wrong (syntax error, not an object, unknown role field, bad type, missing prompt file, workflow without `start`/`states`) is never skipped: `/agent` shows `<file>: <problem>` as an error (`/agent pi` still works), `GET /api/agents/workflows` answers 500 with `error` and no list, and a run start answers 400 with it. Loaders: `loadAgents`, `loadWorkflows`, `agentDir` in `config.ts`.
- **Roles** (`agents.config.ts` at the repo root, prompts in `prompts/`): a session started with `PHI_AGENT=<role>` takes the role at session start; `/agent <role>` (or `/session <role>`, e.g. `/session meta`) switches a running one, `/agent` lists, `/agent pi` = plain pi. A prompt's `{{session}}` is the session name (meta: its area). `/session desk` makes the one desk above the metas (`desk.ts`, phi.db kv `desk`; a second desk replaces the first, the metas move under it through the hub's parent links). A role sets the prompt (`promptMode` replace or append), the tool allowlist, the model and thinking (from `~/.phi/models.yaml`, role `pi` = `plain`; a role not there uses its `model`: `id`, `provider/id` or `inherit`), set only when a role is newly taken, so `/model` survives `/reload` and resume. The role is saved as a `phi-agent` session entry, so `/reload` and resume keep it. No PHI_AGENT and no `/agent` = nothing changes.
- **Workflows** (`workflows.config.ts`): states of kind agent, fanout, choose, ask, end. Each agent state has `timeout`, `idle`, `retry` and `catch` (own or `defaults`); every loop carries `maxRounds` (running out ends the run `partial`).

## How it is built

- `config.ts`: types, `defineAgents` / `defineWorkflows`, loaders. `graph.ts`: kinds, edges, guards, durations (shared by the rest).
- `engine.ts`: `decide(state, input) -> { events, effects, state }`, pure (time comes in on each input). The run log is append-only JSONL; `replay` / `replayJsonl` rebuild the state from it (a torn last line is dropped). Every report carries a token; a stale token changes nothing.
- `values.ts`: result schema check, `choose` conditions (`field`, `!field`, `a.b`), `over` lookup, `{{goal}}` / `{{item}}` / `{{state.field}}` templates.
- `lint.ts`: config lint (roles exist, every state reaches an end, every loop bounded, timeouts and catch, nothing unreachable).
- `tla.ts`: one TLA+ spec per workflow (agents unfair, engine and timers weakly fair). `node scripts/tlc.mjs` runs TLC on `Spec` (must pass) and `SpecNoTimers` (must fail Termination).
- `index.ts`: the Pi extension (listed in package.json `pi.extensions`); `run.ts`: its `finish` tool (subagents only), `/run` and the `run` tool.
- `hub.ts`: the hub routes (`/api/agents/...`); `runner.ts`: feeds the engine, writes the log, carries out the effects (cap 2, deadline timer, tmux watch, restart replay); `store.ts`: the run log; `tmux.ts`: the hub's `phi-agents` tmux; `settings.ts`: the `agents.workflows` switch; `web.ts`: "Run workflow…" in the palette.

## Ownership

- **Writes:** phi.db kv `desk` (`desk.ts`: the desk session and the one before); a `phi-agent` (role) and `phi-run` (a subagent's run token) custom entry in the session file; `~/.phi/runs/<id>.jsonl` (the hub, only with workflows on); tmux sessions on the `phi-agents` socket.
- **Check:** `node scripts/test.mjs tests/agents/*.test.mjs` (hub flows with a fake pi: `flow-hub-runs`; setting off: `flow-workflows-off`); TLC: `tests/agents/flow-tlc.test.mjs` (nightly) or `node scripts/tlc.mjs`.
