// The Health tab kind on the page (brook 12-19): the + menu's "Health" opens one tab with the /health views (Summary,
// Dev, Agents, Mac, a repo from the Dev table). It reads GET /api/health/<view> (health/hub.ts; the relay forwards it)
// and draws the same sections as the terminal. Tables scroll sideways on the phone.
export const style = String.raw`.hl{position:absolute;inset:0;overflow:auto;padding:12px 16px calc(16px + env(safe-area-inset-bottom));font:13px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--fg,#1d1d1f);background:var(--bg,#fff)}
.hl-nav{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px;position:sticky;top:-12px;padding:8px 0;background:inherit}
.hl-nav button{border:1px solid rgba(127,127,127,.3);border-radius:8px;background:none;color:inherit;font:inherit;padding:4px 10px;cursor:pointer}
.hl-nav button[aria-pressed=true]{background:rgba(127,127,127,.18)}
.hl h3{font-size:13px;margin:14px 0 4px}.hl h3.red{color:#e5484d}.hl pre{margin:0;white-space:pre-wrap}
.hl-scroll{overflow-x:auto;-webkit-overflow-scrolling:touch;max-width:100%}
.hl table{border-collapse:collapse;white-space:nowrap}.hl th,.hl td{text-align:left;padding:3px 10px 3px 0;border-bottom:1px solid rgba(127,127,127,.15)}
.hl td a{color:inherit;text-decoration:underline;cursor:pointer}
@media (max-width:699px){.hl{padding:10px;font-size:12px}}`;

export default String.raw`
function healthDraw(box,d,go){const nav=[['','Summary'],['dev','Dev'],['agents','Agents'],['mac','Mac']];
  box.innerHTML='<div class="hl-nav">'+nav.map(([v,l])=>'<button type="button" data-v="'+v+'" aria-pressed="'+(d.view===v)+'">'+l+'</button>').join('')+'<button type="button" data-v="'+esc(d.view)+'" title="Refresh">↻</button></div>'
    +d.sections.map(s=>'<h3'+(s.red?' class="red"':'')+'>'+esc(s.title)+'</h3>'+(s.lines?'<pre>'+esc(s.lines.join('\n'))+'</pre>':'')
      +(s.table?'<div class="hl-scroll"><table><tr>'+s.table.head.map(h=>'<th>'+esc(h)+'</th>').join('')+'</tr>'+s.table.rows.map((r,i)=>'<tr>'+r.map((c,j)=>'<td>'+(j===0&&s.table.link?.[i]?'<a data-v="'+esc(s.table.link[i])+'">'+esc(c)+'</a>':esc(c))+'</td>').join('')+'</tr>').join('')+'</table></div>':'')).join('');
  box.onclick=e=>{const x=e.target.closest('[data-v]');if(x)go(x.dataset.v)}}
async function healthShow(box,v){try{healthDraw(box,await api('/api/health'+(v?'/'+encodeURIComponent(v):'')),w=>healthShow(box,w))}catch(e){box.textContent='Health did not load: '+(e?.message||e)}}
window.__healthShow=healthShow;
tabKind({id:'health',label:'Health',plus:'Health',list:async()=>(ui.health?[ui.health]:[]),
  async open(){if(!ui.health){ui.health={id:'health',created:Date.now()};await saveUi(['health'])}return ui.health},
  rows:()=>ui.health?[{id:'health',kind:'health',created:ui.health.created||0,updated:ui.health.created||0,program:'health',folder:'Health',running:false,doneAt:0,session:{id:'health',name:'Health'}}]:[],
  async mount(info,el){const box=document.createElement('div');box.className='hl';el.append(box);void healthShow(box,'');
    return{id:info.id,focus:()=>{},resize:()=>{},dispose:()=>box.remove(),close:()=>{delete ui.health;void saveUi(['health'])}}}});
`;
