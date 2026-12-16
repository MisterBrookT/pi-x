# Resolve an old outside notice

Outside senders cannot add or update 4u items. They can resolve an existing notice by its original source and key. Send new alerts to the [owning session](alerts.md).

## CLI

```
node ~/.phi/live/personal/scripts/4u.mjs resolve --source <s> --key <k> [--why "..."]
```

Stdout is one JSON line: `{"id": "...", "status": "resolved|not_found"}`. For `not_found`, `id` is empty. Exit codes: `0` for either result, `2` for bad arguments or a refused add, and `1` for a Phi failure.

## HTTP

`POST /api/foryou/intake` with `Authorization: Bearer <hub token>` and body `{"op": "resolve", "source": "...", "key": "...", "why": "..."}`. The reply is the same JSON, with status `200`. Bad arguments and refused adds return `400`; a missing or invalid token returns `401`.

The close reason is `<source>: <why>`, or `<source>: resolved` when no reason was given.
