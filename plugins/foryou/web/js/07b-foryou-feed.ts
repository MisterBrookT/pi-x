// Phone page script, verbatim, in page order (split, brook 11-10).
export default String.raw`function fyFeedHtml(inChat){if(fyDetail)return fyDetailHtml(()=>fyFeedHtml(inChat));const P=forYou.pending||[],H=forYou.handled||[],n=P.length;
const probs=forYou.problems||[],CS=forYou.cards||[],nw=(forYou.onit||[]).length+(forYou.lines||[]).filter(l=>l.mode==='working').length;
let h='';
if(probs.length)h+='<p class="fy-warn" role="status" title="'+esc(probs.map(p=>p.text).join('\n'))+'"><span class="ln-dot waiting"></span>'+esc(probs.find(p=>/lost Full Disk Access/.test(p.text))?.text.replace(/:.*/,'')||(probs.map(p=>String(p.text).split(/[:\s]/)[0]).filter((x,k,a)=>a.indexOf(x)===k).join(', ')+' paused'))+'</p>';
/* brook 11-15: the feed page is the filter log; cards live on the strip and in the 4u chat. *//* brook 12-04: the feed log lives only in the inspector's Feed tab, not on the 4u page. */h+=tlFeed(CS);return h} function setForYou(open){$("forYouPage").hidden=!open;if(!open)for(const k in fyReplied)delete fyReplied[k];if(open){setDrawer(false);markForYouSeen()}}
function markForYouSeen(){localStorage.phiForYouSeen=String(Date.now());} /* The bell opens the 4u list (brook 12-14: no 4u session). */function openForYou(){markForYouSeen();setForYou(true);renderForYou()} $("closeForYou").onclick=()=>setForYou(false); /* The 4u badge (fyBadge, core/js/08-sessions.ts) is the foryou part count (core/screen-state.ts), shown as the 4u row unread count. */
`;
