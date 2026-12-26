# Roles and workflows

- **A role** sets a session's prompt, tools and model. Any Pi can use one.
- **A workflow** moves a goal through fixed steps, each done by a fresh Pi session, a command or a question to you. Code picks the next step, never a model. It needs the Phi app, whose hub runs it.

Both are your own files in the Pi agent folder (`$PI_CODING_AGENT_DIR`, default `~/.pi/agent`). pi-x ships none: without them the only role is `pi`, plain Pi.

## agents.config.ts

```ts
export default {
  meta: { prompt: "./roles/prompts/meta.md", promptMode: "append" }, // Pi's prompt plus this file, every tool
  researcher: { prompt: "./roles/prompts/researcher.md", tools: ["read", "bash", "web_search", "fetch_content", "finish"] },
  worker: { prompt: "./roles/prompts/worker.md", tools: ["read", "bash", "edit", "write", "finish"], worktree: true },
  reviewer: { prompt: "./roles/prompts/reviewer.md", tools: ["read", "bash", "finish"], model: "inherit" },
};
```

- **Take a role:** `PHI_AGENT=researcher pi` at the start, or `/agent researcher` in a session (`/session researcher` is the same). `/agent` lists the roles, `/agent pi` goes back to plain Pi. The role stays after a reload or resume.
- **Tools are a full list.** A role that works in a workflow must name `finish`, or it cannot report. Leave `tools` out for every tool.
- **Model:** `~/.phi/models.yaml` wins if it has the role; else `model` and `thinking` from this file.
- **`worktree: true`** gives each workflow session its own git worktree beside the repo. It is not removed afterwards.
- `skills` and `maxTurns` are accepted but do nothing yet.

An edit counts the next time a role is taken or a run starts. A mistake is never skipped: `/agent` shows `<file>: <problem>`, and no run starts.

## The desk

Two role names mean more in the Phi app:

- **`meta`** leads the sessions of one area. The board shows them under it.
- **`desk`** is the one session above every meta. A second `/agent desk` takes over, and the old desk becomes plain Pi.

## workflows.config.ts

```ts
export default {
  build: {
    description: "Research splits the goal, workers do the parts, a reviewer checks",
    goalFields: ["Task"],
    start: "research",
    states: {
      research: { agent: "researcher", prompt: "Break down {{goal.Task}}", result: { tasks: "string[]" }, next: "work" },
      work: {
        fanout: { agent: "worker", over: "tasks", maxConcurrency: 2 },
        prompt: "Do this: {{item}}",
        result: { summary: "string", pr: "number?" },
        next: "review",
      },
      review: {
        agent: "reviewer",
        prompt: "Goal: {{goal}}\n\nCheck this work:\n{{work}}",
        result: { ok: "boolean", redo: "string[]" },
        choose: [{ if: "ok", go: "done" }, { else: "work", only: "redo", maxRounds: 3 }],
      },
      done: { end: "done" },
      blocked: { end: "partial" },
    },
    defaults: { timeout: "2h", idle: "20m", catch: "blocked" },
  },
};
```

Turn it on with `agents.workflows` in `~/.phi/config.json` (off by default). Then:

| Do | How |
|---|---|
| Start | `/run build Task: update the docs`, or "Run workflow…" in the palette |
| List, look, stop | `/run`, `/run status <id>`, `/run cancel <id>` |
| Answer a question | `/run answer <id> <option>` |
| Watch an agent work | `tmux -L phi-agents attach -t <run>-<token>` |

A session can start runs itself only if its role names the `run` tool.

**What a state can be**

| State | What happens |
|---|---|
| `agent` | one Pi session |
| `fanout` | one session per item of a list; `tolerate` says how many may fail |
| `run` | a command, without a shell. Its JSON output is the result, so use it for numbers a model must not report itself |
| `choose` | goes on by a field of the last result |
| `ask` | waits for your answer, with a timeout |
| `end` | `done`, `failed` or `partial` |

**Rules, checked before a run starts**
- Every loop needs `maxRounds`. When the rounds are used up the run ends `partial`, or goes to `outOfRounds`, for example an `ask`.
- Every agent state needs `timeout`, `idle` and `catch`, its own or from `defaults`. An agent that times out, goes quiet, crashes, fails or reports the wrong shape is tried again `retry` times, then goes to `catch`.
- `only: "redo"` runs only the items named there again and keeps the other results.

**In a prompt:** `{{goal}}`, `{{item}}`, `{{state}}` and `{{state.field}}`. `goalFields` splits the goal: with `["Task"]`, `Task: Update docs. Note: Keep tests.` gives `{{goal.Task}}` all of it after the label, because `Note` is not declared.

## How a run survives

```mermaid
flowchart LR
  R["/run"] --> E[engine in the hub]
  E -- "1. write" --> L[("~/.phi/runs/&lt;id&gt;.jsonl")]
  E -- "2. then act" --> S[Pi sessions, at most 2 at once]
  S -- "finish, crash or silence" --> E
  L -- "hub restart: replay" --> E
```

- **The hub owns the run,** not the session that started it. That session may reload or end; the agents go on in their own tmux server.
- **Each step is on disk before it happens.** After a restart the hub replays the file and finds its sessions again. It starts no agent twice, but a command that was running runs again.
- **Silence counts.** A busy session is a sign of life. One that stops without `finish` is reminded once, then its idle limit ends the wait.
- **A late report from an old attempt is ignored.**

## Checks

- `node scripts/test.mjs tests/agents/*.test.mjs`
- `node scripts/tlc.mjs` proves for each of your workflows that every run ends and leaves no agent behind. It needs Java and `tla2tools.jar` (paths in the script). GitHub has neither, so the nightly skips it: run it after changing the engine or a workflow.
