// brook 12-19 (/model roles tab, page part): "Page model picker (Ctrl+L, Mac and phone): same three tabs, same file."
// The page's model sheet (base core/js/27-model.ts) owns its All/Scoped toggle; this adds Roles beside
// it: `Models | Roles` at the top of #modelSheet (Tab toggles with a keyboard). Roles: each role with its ordered list
// `provider/id:effort` (first signed-in = active, unsigned dimmed). A role opens its list: change (searchable, signed-in
// first), effort per entry, up/down, remove, + add fallback, auto (clears the key: the default list applies), Save.
// brook 12-19: one row per model in a role. In the model list a model already in the role (not the row being changed) is
// marked `in list`; picking it goes back to that row with its effort focused, no second row.
// Data: GET/POST /api/model-roles (plugins/model-roles/hub.ts, the TUI's writer). An unsigned pick offers Accounts sign-in.
export default String.raw`(()=>{const sh=$('modelSheet');if(!sh)return;
const mr={tab:'models',view:'roles',data:null,role:'',draft:null,dirty:false,edit:-1,q:'',picked:null,note:''};
const bar=document.createElement('div');bar.className='mr-tabs';bar.setAttribute('role','tablist');
bar.innerHTML='<button type="button" role="tab" data-mr-tab="models">Models</button><button type="button" role="tab" data-mr-tab="roles">Roles</button>';
const pane=document.createElement('div');pane.id='mrPane';pane.hidden=true;sh.prepend(pane);sh.prepend(bar);
const mrKey=m=>m.provider+'/'+m.id,mrNow=m=>mr.data?.families?.[mrKey(m)]||m.id,mrSame=(x,m)=>x.provider===m.provider&&mrNow(x)===m.id,mrName=m=>mrKey(m)+(mrNow(m)===m.id?'':' ('+mrNow(m)+')'),mrIn=m=>(mr.draft||[]).findIndex((x,i)=>i!==mr.edit&&mrSame(x,m)),mrOn=m=>!!mr.data?.models.find(x=>mrSame(m,x)&&x.signedIn);
const mrLine=(m,active)=>'<span class="mr-ent'+(mrOn(m)?'':' mr-off')+(active?' mr-act':'')+'">'+esc(mrKey(m))+(m.thinking?':'+esc(m.thinking):'')+(mrNow(m)===m.id?'':' ('+esc(mrNow(m))+')')+(mrOn(m)?'':' <i>not signed in</i>')+'</span>';
function mrTab(t){mr.tab=t;for(const b of bar.querySelectorAll('[data-mr-tab]'))b.setAttribute('aria-selected',String(b.dataset.mrTab===t));
  for(const el of sh.children)if(el!==bar&&el!==pane)el.hidden=t==='roles';pane.hidden=t!=='roles';if(t==='roles'){if(!mr.data)void mrLoad();else mrPaint()}}
function mrApi(){return '/api/model-roles/'+encodeURIComponent(current?.id||'')}
async function mrLoad(){mr.note='Loading…';mrPaint();try{mr.data=await api(mrApi());mr.note=mr.data.error||''}catch(e){mr.note=e.message||'Could not load models.yaml'}mrPaint()}
function mrPaint(quiet){const d=mr.data;let h='';
  if(mr.view==='roles'&&d){h='<p>Roles: models.yaml, first signed-in model is used</p>'+Object.keys(d.roles).map(r=>{const l=d.roles[r],a=l.findIndex(m=>m.signedIn);
    return '<button type="button" class="mr-role" data-mr-role="'+esc(r)+'"><b>'+esc(r)+(d.auto.includes(r)?' <i>auto</i>':'')+'</b><small>'+(l.length?l.map((m,i)=>mrLine(m,i===a)).join(''):'no models')+'</small></button>'}).join('')}
  else if(mr.view==='role'){const l=mr.draft;h='<button type="button" class="mr-back" data-mr-go="roles">‹ '+esc(mr.role)+(mr.dirty?' <i>unsaved</i>':'')+'</button>';
    if(!l){const def=d.defaults[mr.role]||[];h+='<p class="mr-auto">auto: uses the default list'+(def.length?': '+def.map(m=>esc(mrKey(m))+(m.thinking?':'+esc(m.thinking):'')).join(', '):'')+'</p>'}
    else{const a=l.findIndex(mrOn);h+=l.map((m,i)=>'<div class="mr-row'+(mrOn(m)?'':' mr-off')+(i===a?' mr-act':'')+'"><button type="button" class="mr-pick" data-mr-change="'+i+'"><b>'+esc(mrName(m))+'</b><small>'+(i===a?'active':mrOn(m)?'fallback '+i:'not signed in')+'</small></button>'
      +'<select data-mr-effort="'+i+'" aria-label="Effort">'+['',...d.thinking].map(t=>'<option value="'+t+'"'+((m.thinking||'')===t?' selected':'')+'>'+(t||'default')+'</option>').join('')+'</select>'
      +'<button type="button" class="mr-ic" data-mr-move="'+i+':-1" aria-label="Up"'+(i?'':' disabled')+'>↑</button><button type="button" class="mr-ic" data-mr-move="'+i+':1" aria-label="Down"'+(i<l.length-1?'':' disabled')+'>↓</button><button type="button" class="mr-ic" data-mr-remove="'+i+'" aria-label="Remove">✕</button></div>').join('')}
    h+='<button type="button" data-mr-change="-1"><b>+ add fallback</b></button><button type="button" data-mr-auto><b>auto</b><small>Clear this role: it uses the default list</small></button><div class="mr-save"><button type="button" class="mr-savebtn" data-mr-save'+(mr.dirty?'':' disabled')+'>Save</button></div>'}
  else if(mr.view==='models'){const w=mr.q.toLowerCase().split(/\s+/).filter(Boolean),all=d.models.filter(m=>m.eligible===true&&w.every(x=>(mrKey(m)+' '+(m.name||'')).toLowerCase().includes(x))).sort((a,b)=>b.signedIn-a.signedIn||mrKey(a).localeCompare(mrKey(b)));
    h='<button type="button" class="mr-back" data-mr-go="role">‹ '+esc(mr.role)+'</button><label class="mr-search"><input type="search" id="mrQ" placeholder="Search models" autocomplete="off" value="'+esc(mr.q)+'"></label><div id="mrModels">'
      +all.slice(0,80).map(m=>'<button type="button" class="mr-model'+(m.signedIn?'':' mr-off')+'" data-mr-model="'+esc(mrKey(m))+'"><b>'+esc(mrKey(m))+'</b><small>'+esc(m.name||'')+(m.signedIn?'':', not signed in')+(mrIn(m)>=0?', in list':'')+'</small></button>').join('')+(all.length>80?'<p>'+(all.length-80)+' more: type to narrow</p>':all.length?'':'<p>No model matches</p>')+'</div>'}
  else if(mr.view==='signin'){const p=mr.picked.provider;h='<button type="button" class="mr-back" data-mr-go="models">‹ models</button><p>'+esc(p)+' is not signed in.</p><button type="button" data-mr-signin><b>Sign in through Accounts</b><small>Opens Settings › Accounts</small></button><button type="button" data-mr-use><b>Use it anyway</b><small>Skipped until '+esc(p)+' is signed in</small></button>'}
  pane.innerHTML=h+(mr.note?'<p class="mr-note" role="status">'+esc(mr.note)+'</p>':'');
  const q=pane.querySelector('#mrQ');if(q&&!quiet){q.focus({preventScroll:true});q.setSelectionRange(q.value.length,q.value.length)}}
function mrOpen(r){mr.role=r;mr.draft=mr.data.auto.includes(r)?null:mr.data.roles[r].map(m=>({provider:m.provider,id:m.id,...(m.thinking?{thinking:m.thinking}:{})}));mr.dirty=false;mr.view='role';mr.note='';mrPaint()}
function mrPut(m){const l=mr.draft||[],old=l[mr.edit],e={provider:m.provider,id:old&&mrSame(old,m)?old.id:m.id};e.thinking=old?.thinking||'medium';if(mr.edit>=0&&mr.edit<l.length)l[mr.edit]=e;else l.push(e);mr.draft=l;mr.dirty=true;mr.view='role';mrPaint()}
async function mrSave(){mr.note='Saving…';mrPaint();try{mr.data=await api(mrApi(),{method:'POST',body:JSON.stringify({role:mr.role,list:mr.draft&&mr.draft.length?mr.draft:null})});mr.dirty=false;mr.note='Saved to models.yaml';mrOpen(mr.role);mr.note='Saved to models.yaml';mrPaint()}catch(e){mr.note=e.message||'Not saved';mrPaint()}}
sh.addEventListener('click',e=>{const t=e.target.closest('[data-mr-tab]');if(t){e.stopPropagation();mrTab(t.dataset.mrTab);return}
  const b=e.target.closest('#mrPane button');if(!b)return;e.stopPropagation();const s=b.dataset;
  if(s.mrRole)return mrOpen(s.mrRole);if(s.mrGo){mr.view=s.mrGo;if(s.mrGo==='roles')mr.note='';mrPaint();return}
  if(s.mrChange!==undefined){mr.edit=Number(s.mrChange);mr.q='';mr.view='models';mrPaint();return}
  if(s.mrMove){const [i,d]=s.mrMove.split(':').map(Number),l=mr.draft;[l[i],l[i+d]]=[l[i+d],l[i]];mr.dirty=true;mrPaint();return}
  if(s.mrRemove!==undefined){mr.draft.splice(Number(s.mrRemove),1);if(!mr.draft.length)mr.draft=null;mr.dirty=true;mrPaint();return}
  if(s.mrAuto!==undefined){mr.draft=null;mr.dirty=true;mrPaint();return}if(s.mrSave!==undefined)return void mrSave();
  if(s.mrModel){const m=mr.data.models.find(x=>mrKey(x)===s.mrModel);if(!m)return;mr.picked=m;const at=mrIn(m);if(at>=0){mr.view='role';mrPaint(true);pane.querySelector('[data-mr-effort="'+at+'"]')?.focus();return}if(m.signedIn)mrPut(m);else{mr.view='signin';mrPaint()}return}
  if(s.mrUse!==undefined)return mrPut(mr.picked);
  if(s.mrSignin!==undefined){showModel(false);if(typeof showSettings==='function'){showSettings();if(typeof setPage==='function')setPage('accounts')}}},true);
sh.addEventListener('change',e=>{const s=e.target.closest('[data-mr-effort]');if(!s)return;const m=mr.draft[Number(s.dataset.mrEffort)];if(s.value)m.thinking=s.value;else delete m.thinking;mr.dirty=true;mrPaint()});
sh.addEventListener('input',e=>{if(e.target.id!=='mrQ')return;mr.q=e.target.value;mrPaint()});
document.addEventListener('keydown',e=>{if(sh.hidden||e.key!=='Tab'||e.metaKey||e.ctrlKey||e.altKey)return;e.preventDefault();e.stopPropagation();mrTab(mr.tab==='roles'?'models':'roles');focusIn(mr.tab==='roles'?pane:sh)},true);
/* The base repaints the sheet with each snapshot and disables its buttons while Pi works; models.yaml is not the session's. */
hooks.on('model',()=>{if(!bar.querySelector('[aria-selected]'))mrTab('models');queueMicrotask(()=>{for(const b of bar.querySelectorAll('button'))b.disabled=false;if(mr.tab==='roles'&&pane.querySelector('button:disabled:not([data-mr-save]):not([data-mr-move])'))mrPaint(true);for(const el of sh.children)if(el!==bar&&el!==pane)el.hidden=mr.tab==='roles'})});
window.mrTab=mrTab})();
`;
