# agents

Agent roles and workflows (design: `docs/agents.md`). Built so far: steps 1 and 2 (roles, engine core, checks). Nothing starts sessions yet.

- **Roles** (`agents.config.ts` at the repo root, prompts in `prompts/`): a session started with `PHI_AGENT=<role>` takes the role at session start; `/agent <role>` switches a running one, `/agent` lists, `/agent pi` = plain pi. A role sets the prompt (`promptMode` replace or append), the tool allowlist, the model (`id`, `provider/id` or `inherit`) and thinking. The role is saved as a `phi-agent` session entry, so `/reload` and resume keep it. No PHI_AGENT and no `/agent` = nothing changes.
- **Workflows** (`workflows.config.ts`): states of kind agent, fanout, choose, ask, end. Each agent state has `timeout`, `idle`, `retry` and `catch` (own or `defaults`); every loop carries `maxRounds` (running out ends the run `partial`).

## How it is built

- `config.ts`: types, `defineAgents` / `defineWorkflows`, loaders. `graph.ts`: kinds, edges, guards, durations (shared by the rest).
- `engine.ts`: `decide(state, input) -> { events, effects, state }`, pure (time comes in on each input). The run log is append-only JSONL; `replay` / `replayJsonl` rebuild the state from it (a torn last line is dropped). Every report carries a token; a stale token changes nothing.
- `values.ts`: result schema check, `choose` conditions (`field`, `!field`, `a.b`), `over` lookup, `{{goal}}` / `{{item}}` / `{{state.field}}` templates.
- `lint.ts`: config lint (roles exist, every state reaches an end, every loop bounded, timeouts and catch, nothing unreachable).
- `tla.ts`: one TLA+ spec per workflow (agents unfair, engine and timers weakly fair). `node scripts/tlc.mjs` runs TLC on `Spec` (must pass) and `SpecNoTimers` (must fail Termination).
- `index.ts`: the Pi extension (listed in package.json `pi.extensions`).

## Ownership

- **Writes:** a `phi-agent` custom entry in the session file (the role).
- **Check:** `node --test tests/agents/*.test.mjs`; TLC: `tests/agents/flow-tlc.test.mjs` (nightly) or `node scripts/tlc.mjs`.
