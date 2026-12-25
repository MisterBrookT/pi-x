# Decisions (phi-personal)

Why the personal plugins are the way they are. Same rules as the base's docs/decisions.md: new entries at the bottom, never edit an old one.

## 2026-12-09: Phi Proactive keeps bundle id dev.brook.phi-proactive and its signing certificate

- **Decision:** the app's bundle id (`dev.brook.phi-proactive`) and signing identity (the first codesigning identity, today "TapTalk Dev") in `scripts/phi-proactive-app/install.sh` are fixed. A test fails if either changes unless this file has a new entry naming the new value. Without the grant the checker asks once (opens the Full Disk Access pane, one 4u item, meta `fda_asked`) and skips WeChat/DingTalk reads, so macOS never pops its per-app prompt.
- **Why:** the project rename changed the bundle id, which silently dropped Full Disk Access; macOS then asked "would like to access data from other apps" on every daemon restart until brook granted it again (12-09 00:30).
- **Cost:** renaming the app or changing the certificate needs a decision entry and a new grant by hand.

## 2026-12-11: the 4u daemon runs under Phi.app; no separate launcher app

- **Decision:** replaces 12-09 "Phi Proactive keeps bundle id ...". The launcher app and its installer are gone. The plist runs `/Applications/Phi.app/Contents/MacOS/phi-mac --run /bin/sh -c ...` (base `apps/phi-mac`, signed with "TapTalk Dev" as `dev.brook.phi`; its build fails on ad hoc or a changed certificate). Install: `npm run daemon:install`. The first-run ask (one Full Disk Access pane open, one 4u item, meta `fda_asked`) now names "Phi".
- **Why:** brook 12-11: "no separate app". One app, one identity, one grant.
- **Cost:** brook turns on Full Disk Access for "Phi" once by hand.

## 2026-12-16: only direct requests and intake from people add 4u items

- **Decision:** a fresh ask from a person can be added by the 4u round. Otherwise, only the `foryou add` tool in a run started by brook's direct prompt may add an item. Health and other alerts go to their owning session if there is one. Line changes, the weekly review, and the Full Disk Access prompt no longer add items; old outside senders may resolve existing notices but not add them.
- **Why:** the list is for what brook wants to act on, not a feed of automated notices.
- **Cost:** outside senders that used 4u for alerts must deliver them to an owner instead.

## 2026-12-21: a release builds the base this repo pins; the pin bump is typechecked first

- **Decision:** the release builds the phi commit named by `@brooktang/pi-x` in this repo's `package.json`, not phi's newest main, and `release.log` names the pair it built (`building <base>+personal-<sha>`, then `live -> ...`; `overlay pin selects base X instead of Y` when the two differ). The strict type check is at 0 errors in `tests/types-baseline.json` and runs in CI on every pull request from the pinned base, so a pin bump that breaks types fails its pull request before any release.
- **Why:** before, the release took phi's newest main whatever this repo pinned, so live could run a base and overlay pair that no pull request here had checked; and with 36 strict errors already on main, a pin bump that added one did not stand out.
- **Cost:** a base fix reaches live only after a pin bump merges here. The error count can only shrink: a new strict error fails CI.
- **Rollback:** `node scripts/release.mjs --rollback` returns live to the previous pair. To undo the pin selection, revert it in the base's `scripts/release.mjs`. The type baseline is never raised: revert the pull request that broke types.

## 2026-12-22: Pi installs the extensions without installing the Phi app

- **Decision:** `@brooktang/pi-extensions` declares native entries in `pi.extensions`. The checked app revision belongs in `phi.base`, not the npm dependency tree. CI loads the package in Pi before fetching that revision. Only the integration job and a Phi release link app files.
- **Why:** installing the app as a dependency meant a plain Pi install depended on its checkout layout and postinstall links. Moving just the revision must not change the npm lock.
- **Cost:** local integration tests need a separate Phi checkout. An app-only service must be requested from the host, not imported from a native entry.
- **Rollback:** restore the previous release pair, not just one half.

## 2026-12-24: no phi pin; a release and CI take phi's newest main

- **Decision:** replaces the pin in 12-21 and 12-22. `phi.base` and the pin bump PRs are gone. A release takes the newest main of phi and of this repo and checks them as a pair; CI here tests against phi's main, and phi's CI runs the tests here that a phi PR reaches.
- **Why:** brook 12-24: every phi fix waited for a bump PR here before it could go live.
- **Cost:** a phi change merged in between can turn a PR here red. A pair that fails its check stays out: the last good pair stays live, and the refusal names the side that moved.
- **Rollback:** `node scripts/release.mjs --rollback` in phi returns live to the previous pair.

## 2026-12-25: a nightly failure goes to a session that owns the code

- **Decision:** the health runner sends each file the nightly hands out (at most 2 a night) as one chat task to the live session that opened the culprit's PR, else to the repo's session, else to tools. The GitHub issue is the only record; it is reopened when the file breaks again. A new break open for 2 nights is told to tools once. Nothing goes on 4u.
- **Why:** issues were filed and nobody took them (7 open on 12-24).
- **Cost:** a wrong culprit sends the task to the wrong session; that session says so on the issue.
- **Rollback:** revert the pull request; the issues are still written.

## 2026-12-25: pix.app holds every macOS permission, with a fixed bundle id and certificate

- **Decision:** `apps/pix` builds pix.app, bundle id `dev.brook.pix`. It runs the computer-use backend, the screen helpers and background jobs (`--run`) as its own children, so macOS asks for each permission once, for one app. An update is signed with the installed app's certificate and refused when its designated requirement differs. Computer use takes pix.app only when it has Accessibility and Screen Recording; before that the older helper app is used.
- **Why:** the permissions were split over a helper app, whatever program had started Pi, and Phi.app. macOS ties a grant to bundle id and certificate, so a change of either loses it.
- **Cost:** a certificate to keep, and one grant by hand for each permission. Any program of the same user can ask the app to act, as with the apps before it. `pix --run` gives Full Disk Access to any command it starts; accepted, because Phi.app's `--run` does the same today.
- **Rollback:** `node apps/pix/app.mjs back`, or remove the app: computer use goes back to the older helper app.
