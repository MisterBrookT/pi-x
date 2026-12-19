// New page (term/, brook 12-19: "4u is in his daily flow"): 4u's inspector views (4u, Feed), the one-line 4u card at the
// top of the sidebar, and its rows in the Inbox (hook inboxRows). Drawing is the old page's (07a-timeline.ts tlFeed,
// 07c-foryou-log.ts fyLogHtml, fyRowText/fySummary) and so are the post page, Do it, reply and Close (07e-foryou-act.ts);
// this file only holds the new page's data and slots.
export default String.raw`
let forYou={pending:[],handled:[],watching:0},fyLoaded=false,liveOk=true,sessions=[];
const waitDoodle=(busy,label)=>'<div class="muted">'+(busy?'Loading…':esc(label))+'</div>';
const fyStrip=()=>forYou.macStrip;
function renderForYou(){fySideCard();const b=$('#dbody');if(b&&(b.dataset.view==='4u'||b.dataset.view==='feed'))void detailsRefresh()}
/* sessions: what a post's progress line and page name (tlProgress), from the sidebar's pi sessions. */
async function fyPoll(){try{forYou=await api('/api/foryou');fyLoaded=true}catch{return}sessions=sideItems.filter(t=>t.session).map(t=>({id:t.session.id,name:t.session.name,busy:!!t.running}));renderForYou()}
/* The sidebar card: one line, '4u 32, 3 need you'; a tap opens the inspector on 4u. */
function fySideCard(){const side=$('#side'),rows=$('#rows');if(!side||!rows)return;let c=$('#fySide');
  const t=fySummary((forYou.pending||[]).length,fyStrip()?.need);
  if(!t){c?.remove();return}
  if(!c){c=document.createElement('button');c.type='button';c.id='fySide';c.className='fy-side';c.onclick=()=>fyShow('4u');rows.before(c)}
  c.textContent=t}
function fyShow(view){detailsView=view;ui.view=view;saveUi(['view']);renderDetailTabs();
  if(innerWidth<=700){document.body.classList.add('show-details');document.body.classList.remove('show-side')}else document.body.classList.remove('hide-details');void detailsRefresh()}
/* The 4u view: the strip rows, then the posts; a tapped title opens the post's own page here (fyDetailHtml, shared).
   One element, kept: a refresh with nothing new returns it unchanged and the base leaves it in place (phi#117), so a reply
   being typed keeps its focus; when new items redraw it, the typed text is put back. */
let fyV2El=null,fyV2Html='';const fyV2Draft={};
function fyView4u(){const el=fyV2El||(fyV2El=document.createElement('div'));el.className='fy-v2 fy-feed';el.onclick=fyV2Click;
  el.oninput=e=>{const b=e.target.closest('[data-fy]');if(b&&e.target.tagName==='TEXTAREA')fyV2Draft[b.dataset.fy]=e.target.value};
  const list=()=>{const rows=(fyStrip()?.rows||[]).map(r=>'<div class="fy-row sr-card" data-row="'+esc(r.id)+'"><p class="sr-t">'+fyRowText(r)+'</p></div>').join('');
    return (rows?'<div class="fy-v2-strip">'+rows+'</div>':'')+tlFeed(forYou.cards||[])};
  const html=fyDetail?fyDetailHtml(list):list();if(html===fyV2Html)return el;
  fyV2Html=html;el.innerHTML=html;
  for(const t of el.querySelectorAll('[data-fy] textarea')){const d=fyV2Draft[t.closest('[data-fy]').dataset.fy];if(d)t.value=d}
  setTimeout(tlLoadImages,0);return el}
/* The session brook has open: the active tab's pi session (a Do it with no area meta session goes there). */
const fyOpenSession=()=>sideItems.find(t=>t.id===active)?.session?.id;
const fyV2Redraw=()=>{fyV2Html='';return detailsRefresh()};
/* Taps: a job chip filters, a title opens the post, Back returns, Do it and Reply send (shared fyAct), Close dismisses. */
async function fyV2Click(e){if(e.target.closest('a'))return;
  const c=e.target.closest('[data-tl-line]');if(c){fyLine=c.dataset.tlLine;return fyV2Redraw()}
  const m=e.target.closest('[data-tl-more]');if(m)return fyToggleMore(m);
  if(e.target.closest('[data-fy-back]')){fyDetail=null;fyDetailWas=false;return fyV2Redraw()}
  const o=e.target.closest('[data-fy-open]');if(o){const row=sideItems.find(x=>x.session?.id===o.dataset.fyOpen);if(row)row.outside?openOutside(row):activate(row.id);return}
  const dt=e.target.closest('[data-fy-detail]');if(dt&&!e.target.closest('button,textarea')){fyOpenDetail(dt.dataset.fyDetail);$('#dbody').scrollTop=0;return fyV2Redraw()}
  const box=e.target.closest('[data-fy]');if(!box)return;const id=box.dataset.fy;
  const cm=e.target.closest('[data-fy-comment]'),x=cm||e.target.closest('[data-fy-do],[data-fy-act]');if(!x)return;
  const text=cm?box.querySelector('textarea').value.trim():'';if(cm&&!text)return;x.disabled=true;
  try{if(x.dataset.fyAct)await fyClose(id);else{await fyAct(id,{text,label:x.textContent.trim(),session:fyOpenSession()});delete fyV2Draft[id]}}
  catch(err){x.disabled=false;composerStatus(err.message||'Could not do that')}}
function fyViewFeed(){const el=document.createElement('div');el.className='fy-v2';el.id='inspFeed';el.innerHTML=fyLogHtml();return el}
hooks.on('detailsViews',()=>[{id:'4u',name:'4u',render:fyView4u},{id:'feed',name:'Feed',render:fyViewFeed}]);
VIEW_ICON['4u']='bell';VIEW_ICON.feed='list';
/* Inbox (base features/inbox, phi#106): 4u items that need brook, short source label first. */
hooks.on('inboxRows',()=>(fyStrip()?.rows||[]).filter(r=>r.urgent||r.kind==='ask').map(r=>({id:'4u:'+r.id,g:'needs',name:'4u',lines:[(r.from?r.from+': ':'')+r.text],open:()=>fyShow('4u')})));
/* The new page has no 4u stream: read the list this often while the page shows. */
const FY_POLL_MS=4000;void fyPoll();const fyTimer=setInterval(()=>{if(!document.hidden)void fyPoll()},FY_POLL_MS);addEventListener('beforeunload',()=>clearInterval(fyTimer));
`;
