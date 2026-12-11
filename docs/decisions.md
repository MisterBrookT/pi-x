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
