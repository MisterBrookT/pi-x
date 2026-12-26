// The task text pi-x wrote for a 4u loop until 2026-12-26 (@foryou mentions, removed). Saved sessions still hold it, so the Mac and
// the phone keep folding it to one line.
export const loopPrompt = it => `A proactive loop from ${it.source}:

**${it.title}**
Why: ${it.why}
Suggested next step: ${it.action}
Original items: ${it.howToRead}

Read the referenced items and any project files you need, then do this next step.
When you stop, record where the loop stands, so whoever picks it up next knows (one of these):
- still in progress: node /x/plugins/foryou/proactive-daemon.ts note ${it.id} "<what is done, what is next>"`;
