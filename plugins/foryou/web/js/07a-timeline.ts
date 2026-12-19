// Phone page script, verbatim, in page order (split, brook 11-10).
// Shared by both pages (brook 12-19): the timeline, the 4u summary and row text; the new page adds it after term/script/06-details.ts too.
export default String.raw`/* The 4u timeline (docs/design.md): one open loop = one post. Person avatar + 16px app badge, "name via App, line, ago, due",
   serif title, two-line context, the latest word as a reply line, the loop's own choices as small text actions, and Ask Pi. */
let fyLine='all';const TLH=[0,1,2,3,4,5,6,7].map(i=>"var(--palette-hue-"+i+")");
const tlHue=n=>TLH[[...n].reduce((h,c)=>(h*31+c.codePointAt(0))>>>0,7)%TLH.length],tlIni=n=>/^[\x00-\x7f]/.test(n)?n.slice(0,1).toUpperCase():n.replace(/老师$/,'').slice(-1);
const tlSrc=i=>{const k=(i.kind||'')+' '+(i.source||'');return/gmail|mail/i.test(k)?'gmail':/wechat/i.test(k)?'wechat':/dingtalk/i.test(k)?'dingtalk':/feishu|lark/i.test(k)?'feishu':'pi'};
/* Each job (line) keeps one colour from the design palette, hashed from its name: a dot on its tag and chip. */
const TLC=TLH;
/* Five fixed categories (4u assigns one per line). One colour each, the same everywhere. */
const TLK={research:['Research',TLH[3]],launch:['Launch',TLH[0]],phd:['PhD',TLH[2]],personal:['Personal',TLH[4]],admin:['Admin',TLH[1]]};
/* Both pages (brook 12-19): the summary line and a strip row's text, short source label first. */
let fyDetail=null,fyDetailWas=false;
const fySummary=(n,need)=>n?'4u '+n+(need?', '+need+' need you':''):'';
const fyRowText=r=>(r.from?'<small class="sr-from">'+esc(r.from)+'</small>':'')+esc(r.text);
const tlGuess=l=>{const t=(l.id+' '+l.name+' '+(l.project||'')).toLowerCase();return /phd|school|某大|school|course|thesis|advisor|review|iclr|paper/.test(t)?'phd':/launch|release|marketing|kol|growth|product|demo/.test(t)?'launch':/bench|eval|train|data|backtest|model|research|experiment/.test(t)?'research':/account|tool|admin|finance|visa|bill|setup|infra/.test(t)?'admin':'personal'};
const tlLK=L=>L?(TLK[L.kind]?L.kind:tlGuess(L)):'';
const tlKindOf=i=>tlLK((forYou.lines||[]).find(l=>l.id===i?.line));
const tlDot=k=>TLK[k]?'<i class="tl-dot" style="background:'+TLK[k][1]+'" aria-hidden="true"></i>':'';
const TLV={gmail:'Gmail',wechat:'WeChat',dingtalk:'DingTalk',feishu:'Feishu',pi:'Pi'};
const tlAgo=t=>{const s=(Date.now()-Date.parse(t))/1e3;return!(s>=0)?'':s<3600?Math.max(1,s/60|0)+'m':s<86400?(s/3600|0)+'h':(s/86400|0)+'d'};
const tlDue=d=>{if(!d)return'';const n=Math.round((Date.parse(d+'T23:59')-Date.now())/864e5);return n<0?'overdue':n===0?'today':n===1?'tomorrow':n<7?new Date(d+'T12:00').toLocaleDateString('en',{weekday:'short'}):d.slice(5)};
const tlImg=(q,cls)=>'<img class="'+cls+'" data-tl-img="'+esc(q)+'" alt="" hidden>';
function tlFace(i){const w=i.who,src=tlSrc(i),badge=src==='pi'?'':'<span class="tl-badge">'+tlImg('badge='+src,'')+'</span>';
if(!w)return '<div class="tl-av pi">π'+badge+'</div>';const q=new URLSearchParams({name:w.name,...(w.source?{source:w.source}:{}),...(w.id?{id:w.id}:{})});
return '<div class="tl-av" style="background:'+tlHue(w.name)+'">'+esc(tlIni(w.name))+tlImg(String(q),'tl-photo')+badge+'</div>'}
function tlPost(i,CS,mode){mode=mode||'';const c=CS.find(x=>x.id===i.id),ch=c?.choices||[],L=(forYou.lines||[]).find(l=>l.id===i.line),d=tlDue(i.due),w=i.latest;
/* Fixed row on every post: the item's own main action(s), then Later, Done, Discuss. Choices that duplicate the fixed ones are folded in. */
/* Same four on every post: Do it (4u decides how), Later, Done, Discuss. */
/* After he taps, the post says it is being done instead of offering the same tap again. */const busy=i.status==='onit'||!!fyReplied[i.id];const acts=(busy?'<span class="tl-act main tl-doing">On it…</span>':'<button type="button" class="tl-act main" data-fy-do="do">'+esc(i.status==='pending'&&i.button||'Do it')+'</button>')+'<button type="button" class="tl-act" data-fy-act="dismiss">Close</button>';
return '<article class="tl-post'+(mode?' tl-'+mode:'')+'" data-fy="'+esc(i.id)+'"><div class="tl-row">'+tlFace(i)+'<div class="tl-body">'
+'<div class="tl-meta"><b>'+esc(i.who?.name||(/^[^:]+:\s*(.{1,24})$/.exec(i.source||'')||[])[1]||'Pi')+'</b><span class="tl-via">via '+TLV[tlSrc(i)]+'</span>'+(L&&mode!=='sub'?'<span class="tl-line">'+tlDot(tlLK(L))+esc(L.name)+'</span>':'')+'<span>'+tlAgo(i.at)+'</span>'+(d?'<span>due '+esc(d)+'</span>':'')+'</div>'
+'<div class="tl-title"'+(mode?'':' data-fy-detail="i:'+esc(i.id)+'"')+'>'+esc(i.title)+'</div>'+(mode==='full'?(i.action&&i.action!==i.why&&i.action.trim()!==String(i.title).trim()?'<div class="tl-ctx">'+fyLink(i.action)+'</div>':''):(i.why||i.action)&&String(i.why||i.action).trim()!==String(i.title).trim()?'<div class="tl-ctx">'+esc(i.why||i.action)+'</div>':'')
+(mode!=='full'&&(i.status==='onit'||fyReplied[i.id])?tlLive(i):'')+(w&&mode!=='full'&&!(i.status==='onit'||fyReplied[i.id])?(()=>{const you=/^(brook|he) (said|chose|tapped|asked|replied)/i.test(w.text);return tlCom({by:you?'You':'Pi',kind:you?'you':w.by==='prepared'?'prepared':'note',at:w.at,text:w.text},i)})():'')
+'<div class="tl-acts">'+acts+(mode==='full'&&i.autonomy?'<button type="button" class="fj-auto fp-auto" data-fy-iauto="'+esc(i.id)+'" title="do / prepare / discuss. Tap to change.">'+esc(i.autonomy)+'</button>':'')+(mode?'</div></div></div></article>':'</div>'
+'<div class="tl-reply" hidden><textarea rows="1" maxlength="2000" placeholder="Talk it through with Pi" aria-label="Discuss"></textarea><button type="button" data-fy-comment>Send</button></div></div></div></article>')}
/* A loop's comments on its post page, oldest first (forYouView builds item.thread). The draft folds to 2 lines. */
/* Each comment has a face: You = brook's photo (avatar alias "me"), Pi = π, the sender = their face. Only his and the sender's words show; Pi's notes become the progress card. */
const tlMini=(by,kind,i)=>{if(kind==='you')return '<div class="tl-mav" style="background:'+tlHue('brook')+'">B'+tlImg('name=me','tl-photo')+'</div>';if(kind==='source'&&i.who){const q=new URLSearchParams({name:i.who.name,...(i.who.source?{source:i.who.source}:{}),...(i.who.id?{id:i.who.id}:{})});return '<div class="tl-mav" style="background:'+tlHue(i.who.name)+'">'+esc(tlIni(i.who.name))+tlImg(String(q),'tl-photo')+'</div>'}return '<div class="tl-mav pi">π</div>'};
const tlCom=(e,i)=>'<div class="tl-comment tl-c-'+esc(e.kind||'note')+'">'+tlMini(e.by,e.kind,i)+'<div class="tl-cb"><div class="tl-t">'+esc(e.kind==='you'?'You':e.kind==='prepared'?'Draft for '+(i.who?.name||'them'):e.by||'Pi')+(e.at&&tlAgo(e.at)?', '+tlAgo(e.at)+' ago':'')+'</div><p>'+fyLink(e.text||'')+'</p>'+(e.kind==='prepared'?'<button type="button" class="tl-more" data-tl-more>▸ show</button>':'')+'</div></div>';
function tlThread(i){const T=[...(i.thread||[])].filter(e=>e.kind==='you'||e.kind==='source'||e.kind==='prepared'),mine=fyReplied[i.id];if(mine&&!T.some(e=>e.kind==='you'&&e.text===mine.text))T.push({by:'You',at:mine.at||new Date().toISOString(),text:mine.text,kind:'you'});
return tlProgress(i)+(T.length?'<div class="tl-thread">'+T.map(e=>tlCom(e,i)).join('')+'</div>':'')}
/* What the agent did, as one small card: who works on it, state, the latest line, how many steps. Tap = open that session. */
/* Receipt on the feed post after brook decides: his move as a "You" line, then one live status line (who works on it, state, latest step). */
function tlLive(i){const T=[...(i.thread||[])].filter(e=>e.kind==='you'),mine=fyReplied[i.id];if(mine&&!T.some(e=>e.text===mine.text))T.push({by:'You',at:mine.at,text:mine.text,kind:'you'});const you=T.at(-1);
return '<div class="tl-thread">'+(you?tlCom(you,i):'')+'</div>'+(tlProgress(i)||'<div class="tl-prog"><span class="tl-pdot working"></span><span class="tl-pmain"><span class="tl-ph"><b>4u</b> Received</span><span class="tl-pl">Deciding who does it…</span></span></div>')}
function tlProgress(i){const N=(i.thread||[]).filter(e=>e.kind==='note'||e.kind==='status'),sid=i.session||'',ses=sid?sessions.find(s=>s.id===sid):null;if(!ses)return'';
const last=N.at(-1),st=ses?.busy?'working':i.status==='pending'?'you':i.status==='onit'?'waiting':'quiet',lbl={working:'Working',you:'Needs you',waiting:'Waiting',quiet:'Idle'}[st];
return '<button type="button" class="tl-prog" data-fy-open="'+esc(sid)+'"><span class="tl-pdot '+st+'"></span><span class="tl-pmain"><span class="tl-ph"><b>'+esc(ses.name||sid)+'</b> '+lbl+(N.length?', '+N.length+' update'+(N.length>1?'s':''):'')+(last?.at&&tlAgo(last.at)?', '+tlAgo(last.at)+' ago':'')+'</span>'+(last?'<span class="tl-pl">'+esc(last.text)+'</span>':'')+'</span><span class="tl-pgo" aria-hidden="true">›</span></button>'}
const tlReplyBox=(id,ph)=>'<div class="tl-reply tl-bottom" data-fy="'+esc(id)+'"><textarea rows="1" maxlength="2000" placeholder="'+esc(ph)+'" aria-label="Reply"></textarea><button type="button" data-fy-comment>Reply</button></div>';
/* A line with 2+ open loops is one post: the line's face and name, the newest loop as the body, the rest as "Also". */
function tlGroup(l,T){const n=T[0],w=n.latest,last=fyTs(n.at);
/* The card leads with the newest item, so it wears that item's face and name (like a single post); the job name follows. */
return '<article class="tl-post tl-group" data-fy-detail="l:'+esc(l.id)+'"><div class="tl-row">'+tlFace(n)+'<div class="tl-body"><div class="tl-meta"><b>'+esc(n.who?.name||'Pi')+'</b><span class="tl-via">via '+TLV[tlSrc(n)]+'</span><span>'+esc(l.name)+'</span><span>'+tlAgo(new Date(last).toISOString())+'</span></div>'
+'<div class="tl-title">'+esc(n.title)+'</div>'+(w?'<div class="tl-ctx">'+esc(w.text)+'</div>':n.why?'<div class="tl-ctx">'+esc(n.why)+'</div>':'')
+'<div class="tl-also">Also: '+T.slice(1).map(i=>esc(i.title)).join(', ')+'</div></div></div></article>'}
function tlFeed(CS){const items=[...(forYou.pending||[]),...(forYou.onit||[])].filter(i=>!['done','dismissed','resolved'].includes(i.status)),ls=Object.keys(TLK).filter(k=>items.some(i=>tlKindOf(i)===k)).map(k=>({id:k,name:TLK[k][0]}));
if(fyLine!=='all'&&!ls.some(l=>l.id===fyLine))fyLine='all';const show=items.filter(i=>fyLine==='all'||tlKindOf(i)===fyLine).sort((a,b)=>fyTs(b.at)-fyTs(a.at));
return (ls.length?'<div class="tl-chips">'+[['all','All'],...ls.map(l=>[l.id,l.name])].map(([k,t])=>'<button type="button" class="tl-chip'+(fyLine===k?' on':'')+'" data-tl-line="'+esc(k)+'">'+(k==='all'?'':tlDot(k))+esc(t)+'</button>').join('')+'</div>':'')
+(setTimeout(tlLoadImages,0),'')+(tlRows(show,ls,CS).join('')||waitDoodle(!fyLoaded||!liveOk,'Nothing open'))}
/* One item = one post, newest first. Items of the same job are separate things, never grouped; the job is a coloured tag and a filter chip. */
function tlRows(show,ls,CS){return show.map(i=>tlPost(i,CS))}
/* Photos and app badges come from the Mac (relay-safe JSON); cached per page. */
/* Faces are kept on the phone (Cache Storage): they show at once, even offline, and refresh quietly once a day. */
const TLSTORE='phi-faces-v1',tlKey=q=>location.origin+'/__face/'+encodeURIComponent(q);
async function tlStoreGet(q){try{const r=await (await caches.open(TLSTORE)).match(tlKey(q));return r?await r.text():null}catch{return null}}
async function tlStorePut(q,u){try{await (await caches.open(TLSTORE)).put(tlKey(q),new Response(u,{headers:{'x-at':String(Date.now())}}))}catch{}}
const tlSeen={};function tlStale(q){if(tlSeen[q])return false;tlSeen[q]=1;return caches.open(TLSTORE).then(c=>c.match(tlKey(q))).then(r=>!r||Date.now()-Number(r.headers.get('x-at')||0)>864e5).catch(()=>false)}
function tlFetch(q){return api('/api/foryou/avatar/'+btoa(unescape(encodeURIComponent(q))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')).then(m=>{const u=m&&/^image\/(png|jpeg)$/.test(m.mimeType)?'data:'+m.mimeType+';base64,'+m.data:null;if(u)void tlStorePut(q,u);return u}).catch(err=>err?.status===404||/^no picture$/.test(String(err?.message||''))?null:'retry')}
const tlCache=new Map();function tlLoadImages(){for(const im of document.querySelectorAll('img[data-tl-img]:not([data-done])')){im.dataset.done='1';const q=im.dataset.tlImg;let p=tlCache.get(q);if(!p){const hit=tlStoreGet(q);if(hit){p=hit.then(u=>u||tlFetch(q));tlCache.set(q,p);p.then(u=>u&&u!=='retry'&&tlStale(q)&&tlFetch(q))}}if(!p){p=tlFetch(q);tlCache.set(q,p)}p.then(u=>{if(u==='retry'){tlCache.delete(q);delete im.dataset.done;im.dataset.tries=String((+im.dataset.tries||0)+1);if(+im.dataset.tries<6)setTimeout(tlLoadImages,4000*+im.dataset.tries);return}if(u&&im.isConnected){im.src=u;im.hidden=false}else if(!u)im.closest('.tl-badge')?.remove()})}}
`;
