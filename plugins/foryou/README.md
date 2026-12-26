# foryou (4u)

Watches mail/chats (daemon dev.brook.phi-proactive), finds what needs brook, the 4u list, memory (`remember` asks Save / Don't save for facts about brook and writes a person at once; no guard on direct edits).
New items come from a person's fresh message that asks brook for something, or from `foryou add` when brook asks in a direct prompt. Alerts, other sessions, and 4u's own housekeeping do not add items.

Replay a past round through the current prompt (dry): `node scripts/foryou-replay.mjs <round id>`.

Models: rounds use role `4u-round`, the quota fallback `helper-fallback` (`shared/models.ts`; `~/.phi/config.json` `models` overrides).

## How it is built

`index.ts` is the Pi extension (the 4u list in every session, `remember`); `route.ts` picks where a prompt from the list goes (no 4u session since 12-14: the area's meta session, else the open session, else it stays); `daemon.ts` is the launchd daemon that runs rounds; `hub.ts` its phone routes; `web.ts` + `web/` its phone page pieces; both pages share the post page, Do it, reply and Close (`web/js/07e-foryou-act.ts`: one message through POST `/api/foryou/batch`), today's page prefilling the composer first, the New page acting from the inspector.

```mermaid
flowchart LR
  src[mail imap.ts / Feishu / DingTalk / WeChat] --> sources[proactive-sources.ts] --> round[round.ts + prompt.md]
  round --> model[model-call.ts] --> db[(foryou.db via db.ts)]
  db --> hub[hub.ts: phone 4u view] & mac[index.ts: Mac strip]
```

- WeChat: `wechat-db.ts` reads msgsync's `msg.db` read-only (default `~/data/msg/msg.db`; another path: `file` on the WeChat source in `config.json`). No file: said once in the log, the other sources go on.
- Store: `db.ts`, `proactive-store.ts`, `items.ts`
- Filters and rules: `source-rules.ts`, `filter*.ts`
- Memory: `proactive-memory.ts`, `memory-*.ts`

## Ownership

- **Writes:** ~/.phi/proactive/foryou.db (items, messages, rounds, sources, meta: `db.ts`; people: `people.ts`; chat rules: `filtered.ts`). Hand-edited: ~/.phi/config.json `foryou` (settings) and prompt.md (the round prompt, seeded if missing). daemon.log is a log. Saved memory goes into the installed about-me skill's SKILL.md.
- **Check:** `npm --prefix ~/.phi/live run doctor` (4u daemon, data files); ~/.phi/proactive/daemon.log; `node scripts/test.mjs tests/foryou/*.test.mjs`.
