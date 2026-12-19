// New page (term/, brook 12-19: "4u is in his daily flow"): 4u's inspector views (4u, Feed), the one-line 4u card at the
// top of the sidebar, and its rows in the Inbox (hook inboxRows). Drawing is the old page's (07a-timeline.ts tlFeed,
// 07c-foryou-log.ts fyLogHtml, fyRowText/fySummary); this file only holds the new page's data and slots.
export default String.raw`
let forYou={pending:[],handled:[],watching:0},fyLoaded=false,liveOk=true,sessions=[];
const waitDoodle=(busy,label)=>'<div class="muted">'+(busy?'Loading…':esc(label))+'</div>';
const fyStrip=()=>forYou.macStrip;
function renderForYou(){fySideCard();const b=$('#dbody');if(b&&(b.dataset.view==='4u'||b.dataset.view==='feed'))void detailsRefresh()}
async function fyPoll(){try{forYou=await api('/api/foryou');fyLoaded=true}catch{return}fySideCard()}
/* The sidebar card: one line, '4u 32, 3 need you'; a tap opens the inspector on 4u. */
function fySideCard(){const side=$('#side'),rows=$('#rows');if(!side||!rows)return;let c=$('#fySide');
  const t=fySummary((forYou.pending||[]).length,fyStrip()?.need);
  if(!t){c?.remove();return}
  if(!c){c=document.createElement('button');c.type='button';c.id='fySide';c.className='fy-side';c.onclick=()=>fyShow('4u');rows.before(c)}
  c.textContent=t}
function fyShow(view){detailsView=view;ui.view=view;saveUi(['view']);renderDetailTabs();
  if(innerWidth<=700){document.body.classList.add('show-details');document.body.classList.remove('show-side')}else document.body.classList.remove('hide-details');void detailsRefresh()}
function fyView4u(){const el=document.createElement('div');el.className='fy-v2 fy-feed';
  const rows=(fyStrip()?.rows||[]).map(r=>'<div class="fy-row sr-card" data-row="'+esc(r.id)+'"><p class="sr-t">'+fyRowText(r)+'</p></div>').join('');
  el.innerHTML=(rows?'<div class="fy-v2-strip">'+rows+'</div>':'')+tlFeed(forYou.cards||[]);el.onclick=fyV2Click;return el}
/* The few taps the inspector needs: a job chip filters, Close dismisses (the same route as the old page). */
async function fyV2Click(e){const c=e.target.closest('[data-tl-line]');if(c){fyLine=c.dataset.tlLine;return renderForYou()}
  const x=e.target.closest('[data-fy-act]');if(!x)return;const id=x.closest('[data-fy]').dataset.fy;x.disabled=true;
  try{await api('/api/foryou/'+encodeURIComponent(id)+'/dismiss',{method:'POST',body:'{}'});for(const k of ['pending','onit'])if(forYou[k])forYou[k]=forYou[k].filter(i=>i.id!==id);renderForYou()}catch(err){x.disabled=false;composerStatus(err.message||'Could not do that')}}
function fyViewFeed(){const el=document.createElement('div');el.className='fy-v2';el.id='inspFeed';el.innerHTML=fyLogHtml();return el}
hooks.on('detailsViews',()=>[{id:'4u',name:'4u',render:fyView4u},{id:'feed',name:'Feed',render:fyViewFeed}]);
VIEW_ICON['4u']='bell';VIEW_ICON.feed='list';
/* Inbox (base features/inbox, phi#106): 4u items that need brook, short source label first. */
hooks.on('inboxRows',()=>(fyStrip()?.rows||[]).filter(r=>r.urgent||r.kind==='ask').map(r=>({id:'4u:'+r.id,g:'needs',name:'4u',lines:[(r.from?r.from+': ':'')+r.text],open:()=>fyShow('4u')})));
void fyPoll();setInterval(()=>{if(!document.hidden)void fyPoll()},4000);
`;
