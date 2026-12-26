# Tools and Mac UI

## Tools

| Plugin | Tool | Method |
|---|---|---|
| web | `web_search`, `fetch_content` | Search via the session model's own provider (Claude/Codex), then Exa, then DuckDuckGo, queries in parallel; pages to text with Jina Reader fallback, GitHub repos cloned. Every hop (redirects, DNS) checked against private addresses |
| computer | `computer` | One JS program per call against a small `cua` API over `@injaneity/pi-computer-use`: `look`, `act`, `eval`. Every backend call metered and traced |
| image-gen | `generate_image` | Through the Codex CLI |
| history | `history_search`, `history_read` | SQLite index of past Pi sessions (`~/.phi/history.db`) |

The `computer` tool needs its helper app, installed once: `plugins/computer/helper/README.md`.

Tool exposure: everyday tools on, web included (parent and subagents); specialists `deferred`, found with Pi's `tool_search`. `/tool` is the one place for on / off / auto, saved in phi.db kv `tools`.

## Mac UI

| Plugin | Does |
|---|---|
| editor | Inline completion, list continuation, compact pastes, `@` mentions of 4u items |
| footer | The strip around the input: work line, 4u, session line; `/strip` sets each piece (live preview) |
| context | `/context` opens the full window as a page; Alt+E saves the system prompt to `.phi/system-prompt.md` |
| mermaid | Diagrams rendered in the terminal |
| math | `$…$` LaTeX shown as Unicode in the terminal |
| terminal-support | Otty/kitty capabilities |
| health | `/health rhythm [days]` (7, 14, 30 or 90): read-only report of sleep, active hours, free blocks, after-22 messages, dive-ins and rest days from history.db. Evening (knob `health.evening`, default 18:00-07:00 on `health.days` Mon-Fri): first message each hour shows an only-you wrap-up note. Nothing is blocked; no override |

