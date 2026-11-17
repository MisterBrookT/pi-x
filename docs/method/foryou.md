# 4u: proactive help

4u watches brook's channels, keeps one flat list of what needs him, and prepares the next step. Nothing outbound is sent without brook.

## Flow

```mermaid
flowchart LR
  S[Sources<br/>Feishu, WeChat, Gmail,<br/>DingTalk, docs comments] --> D[daemon]
  D --> F{cheap filter<br/>involves brook?}
  F -- drop --> J[(judgments.jsonl<br/>Filtered view)]
  F -- pass --> U[4u session<br/>pix-foryou]
  U --> L[(the 4u list<br/>inbox.jsonl)]
  L --> M[Mac] & P[phone]
  U -- chat --> W[work sessions]
```

| Part | File | Job |
|---|---|---|
| Daemon | `plugins/foryou/daemon.ts` (launchd `dev.brook.pix-proactive`) | Poll sources (sweep ~10 min, fast lane ~1 min for @mentions/DMs), filter, forward |
| Sources | `proactive-sources.ts`, `fast-lane.ts`, `imap.ts`, `dingtalk-*` | One adapter per channel; a `command` adapter takes any script that prints JSON |
| Filter | `forward.ts`, `model-call.ts` | One cheap call per batch: pass or drop; quota errors fall back to another model |
| Coordinator | `index.ts`, `4u-prompt.md` | The 4u session: `foryou` tool (list, add, update, remove, remember) |
| List | `items.ts`, `inbox-log.ts`, `proactive-store.ts` | An item is text + source + refs. `inbox-log.ts` is the only writer (append-only) |
| Quiet queue | `core/foryou-queue.ts` | While brook and 4u are mid-thread, new batches wait and arrive as one |
| Notebook | `session-status.ts` | After each turn a cheap side call writes one line per session (status.json, activity.jsonl) |
| Memory | `memory-ask.ts` | Any change to brook's memory is asked as a normal question: Save / Don't save |

## Rules that matter

- 4u protects brook's attention: finish the current thread first, new items in one line at the end.
- Sending: company Feishu → draft to clipboard; WeChat read-only; Gmail only after brook OKs the exact text.
- Hand work to the session already on it, then one in the same project; new only when none fits.

## Check

`npm run doctor` (daemon, data files), `~/.pix/proactive/daemon.log`, `node scripts/test-run.mjs --area 4u`.
