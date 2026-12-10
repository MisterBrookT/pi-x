// Phone page script, verbatim, in page order (split, brook 11-10).
export default String.raw`// The 4u card, same as the Mac: one quiet line until tapped; tap the header to fold it again; ‹ › flip cards.
let jobOpen=true,jobAt=0,jobWhere=null;
/* brook 11-17: "one owner per fact, every screen shows it." In 4u, another session's open question is a pointer, not a copy: one line from the session list (s.asks), tap opens that session at its card; answered or cancelled anywhere, the line goes with the next list. */
function askPtrHtml(){if(current?.id!=='phi-foryou')return '';return sessions.filter(s=>s.id!=='phi-foryou'&&typeof s.asks==='string').map(s=>'<button type="button" class="ask-ptr" data-ask-ptr="'+esc(s.id)+'">'+esc((s.name||s.id)+' asks: '+s.asks)+'</button>').join('')}
document.addEventListener('click',e=>{const b=e.target.closest('[data-ask-ptr]');if(b){e.preventDefault();void open(b.dataset.askPtr)}});
/** Second level for an action: where to run it. Here first; then a new session; then sessions that fit. */
function jobTargets(c,x){const t=[{to:'here',label:'Here, in 4u'}];if(c.sessions?.some(s=>s.id==='new'))t.push({to:'new',label:'New session'});const named=(c.choices||[]).some(y=>!['here','discuss','no','new'].includes(y.run));for(const s of c.sessions||[])if(s.id!=='new'&&(named?s.id===x.run:(s.fits||s.id===x.run))&&!t.some(y=>y.to===s.id))t.push({to:s.id,label:'In '+s.name+(s.hint?', '+s.hint:'')});return t.slice(0,4)}
function jobCards(){const cs=current?.cards?.length?current.cards:current?.card?[current.card]:[];if(jobAt>=cs.length)jobAt=0;return cs}
function shownCard(){return jobCards()[jobAt]}
/* While 4u works, new cards never interrupt: one quiet line; the card shows when the turn ends. */
/* 4u's chat: the lines of work, each with who owns it and where it stands (tracked on every turn of the owner). */
let linesOpen=false;
/* The unfinished list lives in the same box: closed (quiet) until brook taps it. Tap a row to talk it through. */
function unfinishedRows(noCards){const day=t=>t?fyDay(t):'';const row=(i,tag)=>'<button type="button" class="ln-row ln-item" data-fy-ask="'+esc(i.id)+'"><span class="ln-dot '+(tag==='Needs you'?'you':tag==='On it'?'working':'quiet')+'"></span><div class="ln-main"><b>'+esc(i.title)+'</b><small>'+tag+(i.due?', due '+esc(day(i.due)):'')+', '+esc(i.source||'')+'</small></div></button>';
return [...(noCards?[]:(forYou.pending||[])).map(i=>row(i,'Needs you')),...(forYou.onit||[]).map(i=>row(i,'On it'))]}
/* Each loop on a line shows its own session and latest word; the line owner is only the default, not every loop's owner. */
function lnLoops(l){const L=(l.loops||[]).filter(x=>x.session&&x.session!=='phi-foryou'&&x.session!==l.owner?.id);if(!L.length)return'';const nm=id=>(sessions.find(s=>s.id===id)||{}).name||id;return '<ul class="ln-loops">'+L.map(x=>'<li data-loop-session="'+esc(x.session)+'"><b>'+esc(nm(x.session))+'</b> '+esc(x.title)+(x.last?'<small>'+esc(x.last.replace(/^[^:]{1,40}:\s*/,''))+'</small>':'')+'</li>').join('')+'</ul>'}
function linesParts(noCards){const ls=(forYou.lines||[]).filter(l=>l.open||l.owner),un=unfinishedRows(noCards);const label={you:'Needs you',working:'Working',waiting:'Waiting',quiet:'Quiet'};
const rows=ls.map(l=>'<div class="ln-row"><span class="ln-dot '+esc(l.mode||'quiet')+'"></span><div class="ln-main"><b>'+esc(l.name)+'</b><small>'+esc(label[l.mode]||'')+(l.owner?', '+esc(l.owner.name||'session')+(l.owner.at?', '+esc(fyAgo(l.owner.at)):''):'')+'</small><p>'+esc(l.owner?.status||l.state||'')+'</p>'+lnLoops(l)+'</div></div>').join('');
const count=un.length+' unfinished, '+ls.filter(l=>l.mode==='working').length+' working',body=(un.length?'<p class="ln-head">Unfinished</p>'+un.join(''):'')+(ls.length?'<p class="ln-head">Lines of work</p>'+rows:'');return{empty:!ls.length&&!un.length,count,body}}
/* With a card showing, the list rides on the card (one element); otherwise it is its own quiet box. */
function linesStrip(){if(current?.busy)return'';if(current?.card&&!current.busy&&!current.question&&jobCards().length)return'';const p=linesParts();if(p.empty)return'';
return '<div class="msg assistant" data-key="lines"><details class="ln-box"'+(linesOpen?' open':'')+'><summary><span>Unfinished &amp; lines</span><small>'+p.count+'</small></summary>'+p.body+'</details></div>'}
/* 4u at work: one steady line (what it is doing, who it waits on, cards held back). Only the words change. */
const FY_DOING={bash:'Running a command',read:'Reading',edit:'Editing',write:'Writing',chat:'Messaging a session',loops:'Updating your cards',computer:'Using the Mac',subagent:'Working with a helper',background:'Starting a job',web_search:'Searching the web',fetch_content:'Reading a page'};
/* 4u's cards as a feed (like a "4u" timeline): one quiet line by default; tap for one row per card
   (source, title, when); tap a row for the full card. Unfinished loops and lines sit under the rows. */
let feed='closed';
function feedRow(c,i){const ago=c.when?fyAgo(c.when):'';return '<button type="button" class="feed-row" data-feed-open="'+i+'">'+fySrc(c)+'<span class="feed-main"><b>'+esc(c.title)+'</b><small>'+esc(c.source||'')+(ago?', '+esc(ago):'')+(c.due?', due '+esc(fyDay(c.due)):'')+'</small></span><i aria-hidden="true">›</i></button>'}
function jobCard(){const cs=jobCards();if(!cs.length)return'';if(feed==='card')return jobCardFull();const lp=linesParts(true),n=cs.length,all=linesParts();
const head='<button type="button" class="feed-head" data-feed="'+(feed==='list'?'closed':'list')+'" aria-expanded="'+(feed==='list')+'"><span class="feed-dot" aria-hidden="true"></span><b>'+n+(n>1?' cards':' card')+'</b><small>'+(all.empty?'':esc(all.count))+'</small><i aria-hidden="true">'+(feed==='list'?'⌃':'⌄')+'</i></button>';
return '<div class="msg assistant" data-key="feed"><div class="feed">'+head+(feed==='list'?cs.map(feedRow).join('')+(lp.empty?'':'<div class="feed-more">'+lp.body.replace('>Unfinished<','>Also open<')+'</div>'):'')+'</div></div>'}
document.addEventListener('click',e=>{const f=e.target.closest('[data-feed]');if(f){feed=f.dataset.feed;renderChat(false);return}const o=e.target.closest('[data-feed-open]');if(o){jobAt=Number(o.dataset.feedOpen);feed='card';renderChat(false)}},true);
function jobWaitLine(){const n=jobCards().length;return n?'<div class="msg assistant" data-key="job-wait"><p class="job-waitline">'+n+(n>1?' things wait':' thing waits')+', shown when 4u is done</p></div>':''}
function jobCardFull(){const cs=[jobCards()[jobAt]].filter(Boolean),c=cs[0];if(!c)return'';const pos=cs.length>1?'<small class="job-pos">'+(jobAt+1)+'/'+cs.length+'</small>':'';
const nav=cs.length>1?'<span class="job-nav"><button type="button" data-job-step="-1" aria-label="Previous card">‹</button>'+pos+'<button type="button" data-job-step="1" aria-label="Next card">›</button></span>':'';
/* One recommended move (the best choice, built from the preparation), and where it runs. */
const ch=c.choices||[],k=ch.findIndex(x=>x.run!=='no'),x=ch[k],where=x?(x.run==='here'?'4u does it':x.run==='discuss'?'Talk it through here first':x.run==='new'?'New session':'In '+(x.name||(c.sessions||[]).find(s=>s.id===x.run)?.name||x.run)):'';
const open=fyOpen.has(c.id);
const ago=c.when?fyAgo(c.when):'';
return '<div class="msg assistant" data-key="job-'+esc(c.id)+'"><div class="ask job-card" data-job="'+esc(c.id)+'"><button type="button" class="feed-back" data-feed="list">‹ All cards</button>'
+'<div class="job-head"><span class="ask-kicker">'+fySrc(c)+'<span class="job-src">'+esc(c.source)+'</span>'+(ago?'<span class="job-ago">'+esc(ago)+'</span>':'')+'</span>'+nav+'</div>'
+'<b class="job-t">'+esc(c.title)+'</b>'+(c.due?'<span class="job-due">Due '+esc(fyDay(c.due))+'</span>':'')
+(c.why?'<p class="job-why">'+esc(c.why)+'</p>':'')
+(c.related?.length?'<div class="job-rel"><small>'+(c.line?'Same thread, '+esc(c.line):'Related')+'</small>'+c.related.map(r=>'<p>'+fySrc(r)+'<b>'+esc(r.title)+'</b></p>').join('')+'</div>':'')
+(c.prepared?'<div class="fy-prep job-prep'+(open?' full':'')+'" data-job-more><small>Prepared'+(open?'':', tap for all')+'</small><div class="fy-pt">'+esc(c.prepared)+'</div></div>':'')
+(x?'<button type="button" class="job-go" data-card="choice" data-choice="'+k+'" data-to="'+esc(x.run)+'"><b>'+esc(x.label)+'</b><small>'+esc(where+(x.task?', '+x.task:''))+'</small><i aria-hidden="true">→</i></button>':'')

+'<div class="job-links"><button type="button" data-card="no">Close</button></div></div></div>'}
async function answerCard(answer,text,choice,to){const c=shownCard();if(!c)return;feed='closed';try{await api('/api/foryou/'+encodeURIComponent(c.id)+'/card',{method:'POST',body:JSON.stringify({answer,text,choice,to})});composerStatus('')}catch(err){/* brook 12-03: a question already gone says nothing (no 'no question is waiting' row) */composerStatus(/no question is waiting/i.test(err.message||'')?'':err.message||'Could not answer')}}
async function answer(value){if(!current?.question)return;try{await api('/api/sessions/'+encodeURIComponent(current.id)+'/action',{method:'POST',body:JSON.stringify({action:'answer',value})});composerStatus('')}catch(err){/* brook 12-03: a question already gone says nothing (no 'no question is waiting' row) */composerStatus(/no question is waiting/i.test(err.message||'')?'':err.message||'Could not answer')}}
// Update the transcript in place: unchanged messages keep their nodes, so the page does not flash or jump.
/* Keyed patch (brook 11-02, iPad jumps): rows are matched by data-key, not by position. The hub keeps a sliding window of
   recent messages, so each new message drops the oldest; matching by position then saw every row as changed and rebuilt the
   whole chat (images reloaded, heights changed, the view jumped). Now an unchanged row is the same node, a dropped row is removed. */
`;
