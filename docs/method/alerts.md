# Alerts go to the agent that owns them

brook 12-10: a watchdog or health alert is work for an agent, not a line on brook's 4u list. The sender's
config names the owner.

| Sender | Rule | Owner |
|---|---|---|
| mlinfra watch (`watch*.toml`) | per check `notify = "<session>"` | runs, DGX, disk, dashboard -> mlinfra; merge-gate / CI -> the repo's session; kestrel-nightly -> kestrel |
| health runner (`plugins/health/runner.ts`) | `~/.phi/config/owners.json`, per check id (a late nightly: per repo) | the session listed; not listed -> the `lead`; `null` -> nobody. Without the file, or with `send: false`, nothing is sent. A signed-out account is no alert: `/account` shows it |

## Delivery

`node ~/.pix/live/scripts/alert.mjs send --to <session> --from <sender> --key <check:subject> --text "<line>"`
`node ~/.pix/live/scripts/alert.mjs fixed --to <session> --from <sender> --key <check:subject> [--text "<line>"]`

- stdout one JSON line `{"status": "sent|unchanged|fixed|not_open", "to": "<session>", "started"?: true}`; exit 0 ok, 2 bad args (unknown session included), 1 phi failure.
- The message goes to the owner's chat inbox (`plugins/chat/chat.ts` `send`). The same key and text is sent again at most every 4 h, or once per run when it is about a run (a nightly). Memory, disk and late nightly alerts are sent at most once in 24 h, whatever the text. `fixed` sends one note, only for a key that was sent.
- An owner that is not running is started in its folder on its own session (`launchPi`), at most once per 10 min per session; it reads the inbox on start.
- The owning session checks or fixes it. Alerts never add 4u items.

Code: `plugins/chat/alert.ts`, `scripts/alert.mjs`. Tests: `tests/chat/flow-alert-to-agent.test.mjs`, `tests/health/runner.test.mjs`.
