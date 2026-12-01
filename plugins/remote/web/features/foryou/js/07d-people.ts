// Phone page script, verbatim, in page order.
// brook 12-01: the People list on the 4u page (foryou.db people, GET /api/foryou/people), searchable by name, alias or background.
export default String.raw`let ppl=null,pplQ='';
function pplRows(){const q=pplQ.trim().toLowerCase(),L=(ppl||[]).filter(p=>!q||[p.name,...(p.aliases||[]),p.background||''].some(x=>String(x).toLowerCase().includes(q)));
return L.length?L.slice(0,300).map(p=>'<div class="ppl-row"><b>'+esc(p.name)+'</b>'+((p.aliases||[]).length?'<small class="ppl-al">'+esc(p.aliases.filter(a=>!/^(ou|oc|wxid)_/.test(a)).join(', '))+'</small>':'')+(p.background?'<p>'+esc(p.background)+'</p>':'')+(p.last_at?'<small class="ppl-last">'+esc(p.last_at)+(p.last_note?', '+esc(p.last_note):'')+'</small>':'')+'</div>').join(''):'<p class="mem-hint">'+(ppl?'No one found.':'Loading…')+'</p>'}
function pplHtml(){return '<input type="search" class="ppl-q" id="pplQ" placeholder="Search people" autocomplete="off" value="'+esc(pplQ)+'"><div class="ppl-list" id="pplList">'+pplRows()+'</div>'}
async function openPeople(){setDrawer(false);sheet('People',pplHtml());$('sheet').classList.add('memory-sheet');try{ppl=(await api('/api/foryou/people')).people||[]}catch(err){ppl=[]}if($('sheetTitle').textContent==='People')$('pplList').innerHTML=pplRows()}
document.addEventListener('input',e=>{if(e.target.id==='pplQ'){pplQ=e.target.value;$('pplList').innerHTML=pplRows()}});
document.addEventListener('click',e=>{if(e.target.closest('[data-fy-people]')){openPeople()}});
`;
