# phi-personal

brook's phi plugins, on the phi base (MisterBrookT/phi, pinned in package.json). The base is plain Pi plus the phone app;
everything else is here:

- Pi extras: subagents (worker, scout in `agents/`), `job` (shell jobs), `session` (start long-lived sessions), todo (`update_plan`), question, footer, editor,
  context, mermaid, web search and fetch, fast mode, resume, state, terminal support.
- Personal: 4u (foryou), accounts, the Claude and Codex providers (phi-anthropic, phi-codex), chat, computer use,
  image-gen, btw, history, health (`/health`: summary, dev, <repo>, agents, mac).

`plugins/shared/` holds the few modules 2+ of these plugins share that the base no longer uses (models, ask-question,
route-outcome, ...); `../core/` is the base's core, linked in.

## How it fits

- A Pi package (`pi.extensions` in package.json). Pi loads it next to the base: `~/.pi/agent/settings.json` `packages`
  lists `~/.phi/live` (the base) and `~/.phi/live/personal` (this repo).
- The base finds this package's `plugins/<name>/{config,web,hub}.ts` parts by itself (base `plugins/core/installed.ts`).
- `scripts/link-base.mjs` (npm postinstall) links the base's shared folders (plugins/core, remote, ..., state, scripts,
  tests/helpers, tests/fixtures) into this checkout, so `../core/x.ts` imports resolve to the base. The links are
  git-ignored through `.git/info/exclude`. The base skips symlinked plugin folders, so nothing loads twice.
  Default target: `.base/`, a copy of the pinned dependency (Node strips TypeScript types only outside node_modules).
  The live Mac links to the live base release instead (base `scripts/release.mjs`).

## Develop and test

    npm install                      # installs the pinned base and links it
    node scripts/test.mjs            # commit + pr tests, no browser (CI adds --browser and --affected: only the
                                     # files the PR can affect; flaky ones go to tests/quarantine.json)
    node scripts/test.mjs --tier nightly --browser
    node --test tests/<file>.test.mjs   # one file (set PHI_PACKAGES=$PWD)

Bump the base: change the sha after `#` in package.json, `npm install`, run the tests.

Method docs: [models and accounts](docs/method/models.md), [tools and Mac UI](docs/method/tools.md), [alerts](docs/method/alerts.md).
