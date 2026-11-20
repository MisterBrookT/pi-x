# foryou (4u)
Watches mail/chats (daemon dev.brook.pix-proactive), finds what needs brook, the 4u list, memory (asked as Save / Don't save questions).
Writes (brook 11-20, minimal model): ~/.pix/proactive/foryou.db (items, messages, rounds, sources, meta; db.ts only) and config.json (brook's settings + chat rules). daemon.log is a log, memory/ is the 4u memory.
Check: `npm run doctor` (4u daemon, data files); ~/.pix/proactive/daemon.log; `node scripts/test-run.mjs --area 4u`.
