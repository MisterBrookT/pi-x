# 4u intake

The one way an outside sender (mlinfra's watch, other tools) puts a line on brook's 4u list and takes it off.
The sender keeps its own watch; phi owns delivery. This contract is stable: a change needs a `decisions.md` entry.
Code: `plugins/foryou/intake.ts` (one function for the CLI and HTTP), `scripts/4u.mjs`. Tests: `tests/foryou/intake.test.mjs`.

## CLI

```
node ~/.phi/live/scripts/4u.mjs add --source <s> --key <k> --text "<line>" [--ref <r>]...
node ~/.phi/live/scripts/4u.mjs resolve --source <s> --key <k> [--why "..."]
```

- stdout: one JSON line `{"id": "...", "status": "added|updated|unchanged|resolved|not_found"}` (`id` is `""` for `not_found`).
- Exit codes: `0` ok (including `unchanged` and `not_found`), `2` bad args (message on stderr), `1` phi failure.

## HTTP

`POST /api/foryou/intake` on the phi hub, `Authorization: Bearer <hub token>`, body
`{"op": "add"|"resolve", "source", "key", "text", "refs", "why"}`. Reply: the same JSON, status 200; 400 bad args; 401 no token.

## Rules

- The dedupe key is source + key. While an item with that pair is open, `add` replaces its text (`updated`, or
  `unchanged` if the text is the same); no duplicate. After `resolve`, the same key opens a new item.
- Text is made one line (whitespace collapsed) and cut to 300 chars ending in `…`.
- `source` `health` is refused (bad args): health items have one writer, the health runner.
- `resolve` closes the item with `closed_why` `<source>: <why or "resolved">`.
- Stored as a normal `foryou.db` item: `source` = the sender, `source_key` = `intake:<source>:<key>`, `refs` from `--ref`.
