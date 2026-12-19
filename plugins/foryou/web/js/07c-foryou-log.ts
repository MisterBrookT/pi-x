// Phone page script, verbatim, in page order.
// Shared by both pages (brook 12-19): the new page adds it after term/script/06-details.ts too.
// brook 11-15: "use it as some log, like to see what messages come in, how they filtered, which dropped, which in, how updated,
// so that i can know how to iterate". The 4u feed page is this log (GET /api/filter-log); "Filtered" in the drawer opens it too.
export default String.raw`let fyLog=null,fyLogKind='all',fyLogSrc='',fyLogOpen=new Set(),fyLogAt=0,fyLogBusy=false;
const FYL={passed:'PASSED',model:'MODEL DROP',rule:'RULE DROP',error:'ERROR'};
function fyLogTime(at){const d=new Date(at);if(isNaN(d))return '';const t=d.toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',hour12:false});return d.toDateString()===new Date().toDateString()?t:d.toLocaleDateString([],{month:'short',day:'numeric'})+' '+t}
async function fyLogLoad(force){if(fyLogBusy||(!force&&fyLog&&Date.now()-fyLogAt<20000))return;fyLogBusy=true;try{fyLog=await api('/api/filter-log');fyLogAt=Date.now()}catch(err){fyLog=fyLog||{rows:[],stats:null,error:err.message||'Could not load'}}fyLogBusy=false;fyLogPaint()}
/* No log yet (loading, or no filter has run): the old feed shows (doodle / cards) until the log has rows. */
function fyLogHasRows(){if(!fyLog){void fyLogLoad();return false}void fyLogLoad();return !!fyLog.rows?.length}
function fyLogPaint(){if(!document.querySelector('.lg')){if(fyLog?.rows?.length&&typeof renderForYou==='function')renderForYou();return}for(const el of document.querySelectorAll('.lg'))el.outerHTML=fyLogHtml()}
function fyLogRow(r){const g=r.group&&r.group.length>1,open=fyLogOpen.has(r.id),n=g?r.group.reduce((a,x)=>a+x.count,0):r.count;
const title=g?r.group.length+' batches from '+new Set(r.group.map(x=>x.source)).size+' chats':esc(r.source);
const why=r.kind==='error'?esc(r.why):n+' msg'+(n===1?'':'s')+', '+esc(r.why);
const acts=(r.acts||[]).map(a=>'<div class="lg-act">→ 4u: '+(a.did==='new'?'new card':a.did)+', '+esc(a.title)+(a.exact?'':' <small>(likely)</small>')+'</div>').join('');
let body='';if(open){body='<div class="lg-body">'+(g?r.group.map(x=>'<p><b>'+esc(x.source)+'</b> <small>'+esc(fyLogTime(x.at))+', '+x.count+' msg'+(x.count===1?'':'s')+'</small></p>').join(''):(r.msgs||[]).map(m=>'<p><b>'+esc(m.sender||'?')+'</b>'+(m.time?' <small>'+esc(m.time)+'</small>':'')+(m.text?'<br>'+esc(m.text):'')+'</p>').join(''));
const fb=g||r.kind==='error'?'':r.kind==='passed'?['noise','Noise']:['should-pass','Should have passed'];
if(fb)body+='<div class="lg-btns"><button type="button" data-lg-fb="'+fb[0]+'" data-lg-id="'+esc(r.id)+'"'+(r.feedback?' disabled':'')+'>'+(r.feedback===fb[0]?'Marked':fb[1])+'</button></div>';body+='</div>'}
return '<div class="lg-row lg-'+r.kind+(open?' open':'')+'" data-lg-row="'+esc(r.id)+'"><button type="button" class="lg-sum" aria-expanded="'+open+'"><span class="lg-h"><span class="lg-time">'+esc(fyLogTime(r.at))+'</span><span class="lg-src">'+title+'</span><span class="lg-st">'+FYL[r.kind]+'</span></span><span class="lg-why">'+why+'</span>'+acts+'</button>'+body+'</div>'}
function fyLogHtml(){if(!fyLog){void fyLogLoad();return '<div class="lg"><p class="mem-hint">Loading…</p></div>'}void fyLogLoad();
const s=fyLog.stats,rows=(fyLog.rows||[]).filter(r=>(fyLogKind==='all'||r.kind===fyLogKind)&&(!fyLogSrc||(r.group?r.group.some(x=>x.source===fyLogSrc):r.source===fyLogSrc)));
const srcs=[...new Set((fyLog.rows||[]).flatMap(r=>r.group?r.group.map(x=>x.source):[r.source]))].filter(Boolean).slice(0,40);
const chip=(k,l)=>'<button type="button" data-lg-kind="'+k+'" aria-selected="'+(fyLogKind===k)+'">'+l+'</button>';
return '<div class="lg"><div class="fy-chips lg-chips" role="tablist">'+chip('all','All')+chip('passed','Passed')+chip('model','Model drops')+chip('rule','Rule drops')+chip('error','Errors')+'<select class="lg-srcsel" aria-label="Source"><option value="">Source: all</option>'+srcs.map(x=>'<option'+(x===fyLogSrc?' selected':'')+'>'+esc(x)+'</option>').join('')+'</select></div>'+
(s?'<p class="lg-stats">Last 24 h: <b>'+s.in+'</b> messages in, <b>'+s.batches+'</b> batches, <b>'+s.passed+'</b> passed, <b>'+s.model+'</b> model drops, <b>'+s.rule+'</b> rule drops, <b>'+s.cards+'</b> cards, <b>'+s.errors+'</b> errors</p>':'')+
(fyLog.error?'<p class="mem-hint">'+esc(fyLog.error)+'</p>':'')+(rows.length?rows.slice(0,200).map(fyLogRow).join(''):'<p class="mem-hint">Nothing here yet.</p>')+'</div>'}
/* Drawer "Filtered": the same log, in the 4u feed view. */
/* brook 12-13: the feed is the inspector section 'feed', in whichever tab the config puts it. */async function openFeedLog(){setDrawer(false);sheet('');fyLog=null;const t=typeof inspTabOf==='function'?inspTabOf('feed'):undefined;if(t){$('inspFeed').innerHTML='';inspGo({type:'tab',tab:t});return}setForYou(true);renderForYou()}
document.addEventListener('change',e=>{const s=e.target.closest('.lg-srcsel');if(s){fyLogSrc=s.value;fyLogPaint()}});
document.addEventListener('click',async e=>{const k=e.target.closest('[data-lg-kind]');if(k){fyLogKind=k.dataset.lgKind;fyLogPaint();return}
const f=e.target.closest('[data-lg-fb]');if(f){f.disabled=true;try{await api('/api/filter-log/feedback',{method:'POST',body:JSON.stringify({batch:f.dataset.lgId,label:f.dataset.lgFb})});const r=fyLog?.rows?.find(x=>x.id===f.dataset.lgId);if(r)r.feedback=f.dataset.lgFb;f.textContent='Marked'}catch(err){f.disabled=false;composerStatus(err.message||'Could not save')}return}
const sm=e.target.closest('.lg-sum');if(sm){const id=sm.closest('[data-lg-row]').dataset.lgRow;fyLogOpen.has(id)?fyLogOpen.delete(id):fyLogOpen.add(id);fyLogPaint()}});
`;
