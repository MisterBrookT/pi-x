// Phone page script, verbatim, in page order (split, brook 11-10).
export default String.raw`function fyFeedHtml(inChat){if(fyDetail)return fyDetailHtml(inChat);const P=forYou.pending||[],H=forYou.handled||[],n=P.length;
const probs=forYou.problems||[],CS=forYou.cards||[],nw=(forYou.onit||[]).length+(forYou.lines||[]).filter(l=>l.mode==='working').length;
let h=inChat?'':fyStatusTop();
if(probs.length)h+='<p class="fy-warn" role="status" title="'+esc(probs.map(p=>p.text).join('\n'))+'"><span class="ln-dot waiting"></span>'+esc(probs.find(p=>/lost Full Disk Access/.test(p.text))?.text.replace(/:.*/,'')||(probs.map(p=>String(p.text).split(/[:\s]/)[0]).filter((x,k,a)=>a.indexOf(x)===k).join(', ')+' paused'))+'</p>';
/* brook 11-15: the feed page is the filter log; cards live on the strip and in the 4u chat. */h+=(fyLogHasRows()?fyLogHtml():tlFeed(CS));return h} function setForYou(open){$("forYouPage").hidden=!open;if(!open)for(const k in fyReplied)delete fyReplied[k];if(open){setDrawer(false);markForYouSeen()}}
function markForYouSeen(){localStorage.pixForYouSeen=String(Date.now());} /* The bell opens the 4u session (cards are answered there); in that session it opens the full list. */function openForYou(){markForYouSeen();const live=sessions.find(s=>s.id==='pix-foryou');if(live){setForYou(false);void open(live.id)}else{setForYou(true);renderForYou()}} $("closeForYou").onclick=()=>setForYou(false); /* The 4u badge (fyBadge, core/js/08-sessions.ts) is the foryou part count (core/screen-state.ts), shown as the 4u row unread count. */
`;
