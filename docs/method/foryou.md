# 4u: proactive help

4u watches brook's channels and keeps one flat list of what needs him. Nothing outbound is sent without brook. There is no
4u session (brook 12-14): meta sessions lead their areas, and a prompt from the list goes to one (docs/agents.md).

## Flow

```mermaid
flowchart LR
  S[Sources<br/>Feishu, WeChat, Gmail,<br/>DingTalk, docs comments] --> D[daemon]
  D --> F{cheap filter<br/>involves brook?}
  F -- drop --> J[(judgments.jsonl<br/>Filtered view)]
  F -- pass --> L[(the 4u list<br/>live.json, inbox.jsonl)]
  L --> M[Mac] & P[phone]
  L -- "Reply, Do all, batch (route.ts)" --> M2[area's meta session<br/>else the open session<br/>else stays on the list]
```

| Part | File | Job |
|---|---|---|
| Daemon | `plugins/foryou/daemon.ts` (launchd `dev.brook.phi-proactive`) | Poll sources (sweep ~10 min, fast lane ~1 min for @mentions/DMs), filter, forward |
| Sources | `proactive-sources.ts`, `wechat-db.ts` (msgsync's msg.db, read-only), `fast-lane.ts`, `imap.ts`, `dingtalk-*` | One adapter per channel; a `command` adapter takes any script that prints JSON |
| Filter | `forward.ts`, `model-call.ts` | One cheap call per batch: pass becomes a 4u list row (`live-strip.ts`), drop goes to judgments; quota errors fall back to another model |
| List in every session | `index.ts` | The `foryou` tool (list, add, update, remove, remember), the strip and its keys |
| Routing | `route.ts`, `hub.ts` | A prompt from the list goes to the item's area meta session, else the open session, else nowhere (503, the item stays) |
| List | `items.ts`, `inbox-log.ts`, `proactive-store.ts` | An item is text + source + refs. `inbox-log.ts` is the only writer (append-only) |
| Memory | `memory-ask.ts` | The foryou `remember` action asks a normal question: Save / Don't save. Agents' direct edits to hub or memory files are not gated (memory guard removed 11-20) |

## Rules that matter

- Sending: company Feishu → draft to clipboard; WeChat read-only; Gmail only after brook OKs the exact text.
- Hand work to the session already on it, then one in the same project; new only when none fits.

## Check

`npm --prefix ~/.phi/live run doctor` (daemon, data files), `~/.phi/proactive/daemon.log`, `node scripts/test-run.mjs --area 4u`.
