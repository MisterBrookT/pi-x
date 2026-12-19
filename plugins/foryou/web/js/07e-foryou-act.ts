// Shared by both pages (brook 12-19, "Do it and reply work on the New page"): a post's own page, Do it, reply, Close.
// One copy: today's page (16-foryou-click.ts, the composer prefill) and the new page (50-v2-foryou.ts, the inspector)
// call these. Do it and reply are one message to the item's area meta session, else the open session (POST
// /api/foryou/batch, route.ts); nothing is taken when nothing can take it.
export default String.raw`/* Tap a post: its own page, like opening a tweet. The post as in the feed but whole, then one comment list
   oldest first (source message, Pi's notes and draft, the session's status, brook's own moves), then one reply box. */
function fyDetailHtml(list){const [t,...r]=fyDetail.split(':'),id=r.join(':');const all=[...(forYou.pending||[]),...(forYou.onit||[]),...Object.values(fyReplied).map(x=>x.item).filter(Boolean)];
const i=t==='i'?all.find(x=>x.id===id):null,l=t==='l'?(forYou.lines||[]).find(x=>x.id===id):null,pend=i&&(forYou.pending||[]).some(x=>x.id===i.id);if(!i&&!l||fyDetailWas&&!pend&&!fyReplied[id]){fyDetail=null;fyDetailWas=false;return list()}
const CS=forYou.cards||[],sid=i?.session||l?.owner?.id||l?.owner?.session,ses=sid?sessions.find(s=>s.id===sid):null;
let h='<div class="fd"><button type="button" class="fd-back" data-fy-back aria-label="Back to the feed"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg><span>Back</span></button>';
if(i)h+=tlPost(i,CS,'full')+tlThread(i)+tlReplyBox(i.id,ses?'Reply, '+(ses.name||'the session')+' sees it':'Reply to Pi');
else{/* Same order and lead as the feed card that was tapped (tlGroup): the newest loop leads, the rest follow as "Also"; the line's own status is a quiet footnote. */const T=all.filter((x,n,A)=>x.line===l.id&&A.findIndex(y=>y.id===x.id)===n&&!['done','dismissed','resolved'].includes(x.status)).sort((a,b)=>fyTs(b.at)-fyTs(a.at));
if(T.length){h+=tlPost(T[0],CS,'full')+tlThread(T[0]);if(T.length>1)h+='<p class="tl-also-h">Also in '+esc(l.name)+'</p><div class="tl-subs">'+T.slice(1).map(x=>tlPost(x,CS,'sub')).join('')+'</div>'}
const st=l.state&&!/^ongoing$/i.test(l.state)?l.state:'';if(st||l.next)h+='<div class="tl-linenote">'+(st?'<p>'+fyLink(st)+'</p>':'')+(l.next?'<p>Next: '+fyLink(l.next)+'</p>':'')+'</div>'}
if(ses&&!i)h+='<button type="button" class="tl-act fd-open" data-fy-open="'+esc(ses.id)+'">Open '+esc(ses.name||'session')+' ›</button>';
setTimeout(tlLoadImages,0);return h+'</div>'}
const fyItem=id=>[...(forYou.pending||[]),...(forYou.onit||[])].find(i=>i.id===id);
/* Do it (no text) or a reply (text): the post turns into "On it" with his words; session = the one he has open. */
async function fyAct(id,{text,label,session}={}){const was=fyItem(id),kind=(forYou.live||[]).some(a=>a.id===id)?'live':'card';
  fyReplied[id]={text:text||label||'Do it',item:was,at:new Date().toISOString()};
  try{const r=await api('/api/foryou/batch',{method:'POST',body:JSON.stringify({items:[{id,kind}],text:text||undefined,session:session||undefined})});
    if(r&&r.sent===0)throw Error('Already handled');
    if(was&&!(forYou.onit||[]).some(i=>i.id===id)){forYou.pending=(forYou.pending||[]).filter(i=>i.id!==id);forYou.onit=[{...was,status:'onit'},...(forYou.onit||[])]}
    renderForYou();composerStatus((text?'Sent to ':'Got it. On it in ')+(r?.to||'a session'));return r}
  catch(err){delete fyReplied[id];throw err}}
/* Close: removed, logged, undoable with /restore. */
async function fyClose(id){await api('/api/foryou/'+encodeURIComponent(id)+'/dismiss',{method:'POST',body:'{}'});for(const k of ['pending','onit'])if(forYou[k])forYou[k]=forYou[k].filter(i=>i.id!==id);renderForYou()}
const fyOpenDetail=key=>{fyDetail=key;fyDetailWas=(forYou.pending||[]).some(x=>'i:'+x.id===key)};
function fyToggleMore(b){const c=b.closest('.tl-comment');c.classList.toggle('open');b.textContent=c.classList.contains('open')?'▾ hide':'▸ show'}
`;
