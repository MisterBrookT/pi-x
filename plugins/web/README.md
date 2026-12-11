# web

`web_search` and `fetch_content`. No settings file and no stored results.

- `search.ts`: per query, the session model's own search (Claude Messages `web_search` on the Claude Code login, or Codex Responses `web_search` on `~/.codex`), then Exa's free MCP, then DuckDuckGo html. Queries run in parallel.
- `fetch.ts`: SSRF-guarded fetch (every DNS answer and redirect hop), HTML to text, Jina Reader fallback, GitHub repos shallow-cloned to a temp dir.
- `index.ts`: the two tools.

Network uses global fetch (Pi routes it through `http(s)_proxy`; plain node needs `NODE_USE_ENV_PROXY=1`).

Check: `node --test tests/web/*.test.mjs`; live: `PHI_LIVE_WEB=1 NODE_USE_ENV_PROXY=1 node --test tests/web/flow-live.test.mjs`.
