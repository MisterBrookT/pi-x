# foryou (4u)

Watches mail/chats (daemon dev.brook.phi-proactive), finds what needs brook, the 4u list, memory (`remember` asks Save / Don't save; no guard on direct edits).
Replay a past round through the current prompt (dry): `node scripts/foryou-replay.mjs <round id>`.

Models: the 4u session uses role `4u`, rounds `4u-round`, the quota fallback `helper-fallback` (`shared/models.ts`; `~/.phi/config.json` `models` overrides; the proactive `config.json` `model` still wins for rounds once written).

## How it is built

`index.ts` is the Pi extension (4u list on the Mac, `remember`); `daemon.ts` is the launchd daemon that runs rounds; `hub.ts` its phone routes; `web.ts` + `web/` its phone page pieces.

```mermaid
flowchart LR
  src[mail imap.ts / Feishu / DingTalk / WeChat] --> sources[proactive-sources.ts] --> round[round.ts + 4u-prompt.md]
  round --> model[model-call.ts] --> items[items.ts] --> db[(foryou.db via db.ts)]
  db --> hub[hub.ts: phone 4u view] & mac[index.ts: Mac strip]
```

- Store: `db.ts` (only writer), `proactive-store.ts`, `items.ts`
- Filters and rules: `source-rules.ts`, `filter*.ts`, `fast-lane.ts`, `who.ts`
- Memory: `proactive-memory.ts`, `memory-*.ts`

## Ownership

- **Writes:** ~/.phi/proactive/foryou.db (items, messages, rounds, sources, meta; db.ts only). Hand-edited: config.json (settings + chat rules) and prompt.md (the round prompt, seeded if missing). daemon.log is a log, memory/ is the 4u memory.
- **Check:** `npm run doctor` (4u daemon, data files); ~/.phi/proactive/daemon.log; `node scripts/test-run.mjs --area 4u`.
