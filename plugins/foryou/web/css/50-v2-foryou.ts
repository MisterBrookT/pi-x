// New page (brook 12-19): the 4u sidebar card and the inspector's 4u and Feed views; posts and log rows keep the old page's styles (13b, 19b).
// brook 12-19 ("at 188 px the cards are cramped, titles wrap word by word"): in the inspector a post has no avatar column,
// the title takes the full width, Do it and Close sit in one row, and the label line truncates.
export default String.raw`.fy-side{display:block;width:calc(100% - 12px);margin:4px 6px;padding:6px 10px;border:1px solid var(--line);border-radius:8px;background:none;color:var(--text);font:inherit;font-size:var(--ui-font-sm);text-align:left;cursor:pointer}
.fy-v2{--size:var(--ui-font-sm);font-size:var(--ui-font-sm)}.fy-v2 .lg{padding:0}.fy-v2 .lg-row{padding:0 4px}.fy-v2 .fy-chips{margin:0;padding:6px 0}
.fy-v2-strip{margin:0 0 12px}.fy-v2-strip .fy-row{padding:4px 0;border-bottom:1px solid var(--line)}.fy-v2-strip p{margin:0}.fy-v2 .sr-from{color:var(--muted);margin-right:.5em;font-size:.85em}
.fy-v2 .tl-chip{min-height:26px;padding:0 9px}
.fy-v2 .tl-post{padding:8px 0 2px;margin:0;border:0;border-bottom:1px solid var(--line);border-radius:0;background:none;box-shadow:none}.fy-v2 .tl-row{display:block}.fy-v2 .tl-av{display:none}
.fy-v2 .tl-meta{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;opacity:.85}.fy-v2 .tl-meta>*{margin-right:6px}.fy-v2 .tl-meta b{max-width:none}
.fy-v2 .tl-title{font:600 var(--ui-font-sm)/1.35 var(--font-ui);margin:3px 0 2px;overflow-wrap:anywhere;cursor:pointer}.fy-v2 .tl-full .tl-title{cursor:auto}
.fy-v2 .tl-acts{flex-wrap:nowrap;margin:2px 0 0}.fy-v2 .tl-act{display:inline-flex;align-items:center;min-height:28px;padding:0 10px 0 0}.fy-v2 .tl-act+.tl-act:not(.tl-ask)::before{margin-right:0}
.fy-v2 .tl-thread,.fy-v2 .tl-subs{margin-left:0}.fy-v2 .tl-reply{margin:4px 0 8px}.fy-v2 .tl-reply.tl-bottom{margin:12px 0 8px!important}
.fy-v2 .tl-reply textarea{min-width:0;min-height:30px;padding:6px 10px;border-radius:12px;font-size:var(--ui-font-sm)}.fy-v2 .tl-reply button{min-height:30px;padding:0 8px;border-radius:12px}
.fy-v2 .tl-prog{padding:6px 8px;min-height:30px;gap:6px}.fy-v2 .fd{padding-bottom:16px}
.fy-v2 .fd-back{display:flex;align-items:center;gap:4px;min-height:28px;border:0;background:none;color:var(--text);font:600 var(--ui-font-sm) var(--font-ui);padding:0}.fy-v2 .fd-back svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}`;
