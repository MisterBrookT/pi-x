# 4u: proactive help

4u reads brook's channels and keeps one flat list of what needs him.

```mermaid
flowchart LR
  S[Feishu, WeChat, Gmail,<br/>DingTalk, docs comments] --> R[one round every 10 min:<br/>one model call if something is new]
  R -- add, merge, update, close --> L[(the 4u list)]
  L --> M[Mac] & P[phone]
  L -- "Reply, batch" --> A[the area's meta session<br/>else the open session<br/>else it stays on the list]
```

## What belongs on the list

- Only a person's fresh message that asks brook for something, or an item brook asked for himself. Alerts go to their owner ([alerts](alerts.md)); other sessions add nothing.
- Hand work to the session already on it, then to one in the same project. Start a new one only when none fits.

## What it may do alone

- **It sends nothing without brook.** Company Feishu: a draft on the clipboard. WeChat: read only. Gmail: only after brook OKs the exact text.
- **Memory about brook** is saved only after he answers Save. Facts about other people are written at once.

These are rules for agents; the code does not enforce all of them.

## When something is wrong

- **It missed something, or the prompt changed:** `node scripts/foryou-replay.mjs <round id>` runs a past round again and writes nothing.
- **A source is silent:** `~/.phi/proactive/daemon.log` has one line per problem.
- **WeChat is missing:** 4u reads the database msgsync writes, `~/data/msg/msg.db` (another path: `file` on the WeChat source in `~/.phi/config.json`). Without it the other sources go on.

Check: `npm --prefix ~/.phi/live run doctor` and `node scripts/test.mjs tests/foryou/*.test.mjs`.
