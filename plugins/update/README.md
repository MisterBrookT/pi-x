# update

What a session does for pi-x's own versions (`scripts/update.mjs`): it records which version it runs from, and an open terminal
session takes a new one by itself.

## Settings (`~/.phi/config.json`, `knobs.update`)

| Key | Values | Meaning |
|---|---|---|
| `reload` | `idle` (default) | wait until nothing runs: no turn, draft, job or helper |
| | `now` | stop a turn, reload, and continue it; a draft comes back; with running jobs or helpers it reloads in place |
| | `off` | only by hand: `/pix reload` |
| `follow` | `false` (default), `true` | install every new commit of main by itself (`scripts/follow.mjs`, started by `scripts/dev.brook.pix-follow.plist`) |

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`).

- It only takes part when pi-x runs from `~/.pix/releases/<version>`.
- It moves by itself once `~/.pix/live` has stayed the same for at least 15 seconds (it looks every 8 seconds). An open question or a waiting message holds that in every mode; `/pix reload` is held only by an open question.
- phi and pi-x never both restart a session: the first one leaves the note `Symbol.for("pi.reload-asked")`, valid for 2 minutes.
- A new version goes live only when it finds the newest model of every Claude and Codex family the running Pi lists (`scripts/newest-models.mjs`); otherwise the version before stays and the owner is told.
- Each session records when it loaded; the last one to reach a new version writes `~/.pix/logs/merge-to-sessions.jsonl` (`times.ts`). `node scripts/update.mjs --status` prints the median of the last 20, red over 3 minutes. A version replaced by the next one before every session ran it has `replaced`: it counts as the slowest when that was over 3 minutes after its merge, else it is told next to the median. An update started by hand has `hand` and is left out.
- A restart passes on the id that finished helpers report to (`shared/subagent-owner.ts`), so no result is lost.

## Ownership

- **Writes:** `~/.pix/run/<pid>.json`, removed on a real quit; `~/.pix/follow.json` (the follower).
- **Check:** `node --test tests/update/update.test.mjs tests/update/reload-now.test.mjs tests/scripts/follow.test.mjs`.
