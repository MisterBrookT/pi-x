# Alerts go to the agent that owns them

An alert is work for an agent, not a line on brook's 4u list. The sender's own config names the owner: `~/.phi/config/owners.json` for pi-x's health checks (format: `plugins/health/owners.ts`), `notify` in its watch files for mlinfra. The owner checks or fixes it.

## Send one

```sh
node ~/.pix/live/scripts/alert.mjs send --to <session> --from <sender> --key <check:subject> --text "<line>"
node ~/.pix/live/scripts/alert.mjs fixed --to <session> --from <sender> --key <check:subject> [--text "<line>"]
```

- It prints one JSON line: `{"status": "sent|unchanged|fixed|not_open", "to": "<session>", "started"?: true}`. Exit codes: 0 ok, 2 bad arguments or an unknown session, 1 a failure here.
- **Keep the key the same for the same problem.** The same key and text is sent again at most every 4 hours. A changed text is sent at once, so keep numbers that always change out of it.
- `fixed` sends one note, and only for a key that was sent.
- An owner that is not running is started and reads the alert then.
