# update

An open terminal session moves to a new pi-x version by itself.

## Settings (`~/.phi/config.json`, `knobs.update`)

| Key | Values | Meaning |
|---|---|---|
| `reload` | `idle` (default) | wait until nothing runs: no turn, draft, job or helper |
| | `now` | stop a turn, reload, and continue it; a draft comes back; with running jobs or helpers it reloads in place |
| | `off` | only by hand: `/pix reload` |
| `follow` | `false` (default), `true` | install every new commit of main by itself, unless only tests, docs or lists CI reads changed since the live version (`scripts/follow.mjs`, started by `scripts/dev.brook.pix-follow.plist`) |
| `pin` | `false` (default), `true` | keep the Pi that pi-x's tests run on at the Pi installed here: at most one auto-merge PR at a time (`scripts/pi-pin.mjs`, run by the same job). If its tests fail, the PR stays open and the owner is told once |

## What can hold an update

- An open question holds it in every mode, also `/pix reload`. A waiting message holds it unless you ask by hand.
- A new version goes live only if it finds the newest Claude and Codex models the running Pi lists. Otherwise the version before stays and the owner is told.

## How long it takes

`node scripts/update.mjs --status` prints the median time from merge to all sessions, over the last 20 versions. Over 3 minutes is red. `replaced` means the next version came before every session had this one. An update started by hand (`hand`) does not count.

Check: `node --test tests/update/update.test.mjs tests/update/reload-now.test.mjs tests/scripts/follow.test.mjs tests/scripts/pi-pin.test.mjs`.
