# 4u: proactive help

4u watches brook's channels, keeps one flat list of what needs him, and prepares the next step. Nothing outbound is sent without brook.

## Flow

```mermaid
flowchart LR
  S[Sources<br/>Feishu, WeChat, Gmail,<br/>DingTalk, docs comments] --> D[daemon]
  D --> F{cheap filter<br/>involves brook?}
  F -- drop --> J[(judgments.jsonl<br/>Filtered view)]
  F -- pass --> L[(the 4u list<br/>live.json, inbox.jsonl)]
  L --> M[Mac] & P[phone]
  U[4u session<br/>pix-foryou] --> L
  U -- chat --> W[work sessions]
```

| Part | File | Job |
|---|---|---|
| Daemon | `plugins/foryou/daemon.ts` (launchd `dev.brook.pix-proactive`) | Poll sources (sweep ~10 min, fast lane ~1 min for @mentions/DMs), filter, forward |
| Sources | `proactive-sources.ts`, `fast-lane.ts`, `imap.ts`, `dingtalk-*` | One adapter per channel; a `command` adapter takes any script that prints JSON |
| Filter | `forward.ts`, `model-call.ts` | One cheap call per batch: pass becomes a 4u list row (`live-strip.ts`), drop goes to judgments; quota errors fall back to another model |
| Coordinator | `index.ts`, `4u-prompt.md` | The 4u session: `foryou` tool (list, add, update, remove, remember) |
| List | `items.ts`, `inbox-log.ts`, `proactive-store.ts` | An item is text + source + refs. `inbox-log.ts` is the only writer (append-only) |
| Memory | `memory-ask.ts` | The foryou `remember` action asks a normal question: Save / Don't save. Agents' direct edits to hub or memory files are not gated (memory guard removed 11-20) |

## Rules that matter

- 4u protects brook's attention: finish the current thread first, new items in one line at the end.
- Sending: company Feishu → draft to clipboard; WeChat read-only; Gmail only after brook OKs the exact text.
- Hand work to the session already on it, then one in the same project; new only when none fits.

## Check

`npm run doctor` (daemon, data files), `~/.pix/proactive/daemon.log`, `node scripts/test-run.mjs --area 4u`.
