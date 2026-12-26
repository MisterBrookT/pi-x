// The inspector's Canvas section (tools 12-26; the /v2/ page's board tab before): one drawing per session, made with
// perfect-freehand on a plain canvas. Off until an inspector tab lists `canvas` (Settings > Inspector); while it is not shown
// nothing is loaded, drawn or kept. Apple Pencil pressure comes from pointer events (pointerType pen); a mouse or finger gets
// simulated pressure. Two fingers or space+drag pan and zoom. Strokes are kept in board space (the view is {x, y, z}), saved
// to the hub (plugins/board/hub.ts) with a PNG, and each finished stroke goes to the other pages at once (`board` events).
export default String.raw`
const boardColors=['#1d1d1f','#e5484d','#0b6bcb'],boardPage=crypto.randomUUID();let board=null;
const boardOpts=(s,last)=>({size:s.size,thinning:0.6,smoothing:0.5,streamline:0.4,simulatePressure:!s.pen,last});
function boardPath(ctx,s,last=true){const o=freehand.getStroke(s.pts,boardOpts(s,last));if(!o.length)return;ctx.beginPath();ctx.moveTo(o[0][0],o[0][1]);
  for(let i=1;i<o.length;i++){const a=o[i],b=o[(i+1)%o.length];ctx.quadraticCurveTo(a[0],a[1],(a[0]+b[0])/2,(a[1]+b[1])/2)}ctx.closePath();ctx.fillStyle=s.color;ctx.fill()}
/* The PNG: the strokes' bounds plus a margin, on white. */
function boardPng(strokes){const p=strokes.flatMap(s=>s.pts);if(!p.length)return '';
  const pad=24,x0=Math.min(...p.map(q=>q[0]))-pad,y0=Math.min(...p.map(q=>q[1]))-pad,w=Math.max(...p.map(q=>q[0]))+pad-x0,h=Math.max(...p.map(q=>q[1]))+pad-y0;
  const k=Math.min(2,4000/Math.max(w,h)),c=document.createElement('canvas');c.width=Math.ceil(w*k);c.height=Math.ceil(h*k);const ctx=c.getContext('2d');
  ctx.fillStyle='#fff';ctx.fillRect(0,0,c.width,c.height);ctx.setTransform(k,0,0,k,-x0*k,-y0*k);for(const s of strokes)boardPath(ctx,s);return c.toDataURL('image/png')}
/* What other pages draw comes on the page's own event stream. */
hooks.on('stream',ev=>ev.addEventListener('board',e=>{let m;try{m=JSON.parse(e.data)}catch{return}const b=board;if(!b||m.from===boardPage||b.name!==m.name)return;
  if(m.add)b.put(m.add);else if(m.strokes)b.take(m.strokes);b.draw()}));
/* A page that slept or lost its stream missed strokes: it reads the board again before it saves its own list over them. */
const boardStale=()=>{if(!board)return;board.stale=true;void board.load()};
hooks.on('stream',ev=>{boardStale();ev.addEventListener('open',boardStale);ev.addEventListener('sessions',()=>{if(board?.stale)void board.load()})});
hooks.on('offline',()=>{if(board)board.stale=true});document.addEventListener('visibilitychange',()=>{if(!document.hidden)boardStale()});
const boardSvg={pen:'<path d="M4 20l4-1 11-11-3-3L5 16z"/>',eraser:'<path d="M8 20h12M5 15l8-8 6 6-6 6H9z"/>',undo:'<path d="M9 14L4 9l5-5M4 9h10a6 6 0 010 12h-3"/>',redo:'<path d="M15 14l5-5-5-5M20 9H10a6 6 0 000 12h3"/>',
  clear:'<path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/>',send:'<path d="M4 12l16-8-6 16-2-7z"/>'};
const boardIcon=n=>'<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'+boardSvg[n]+'</svg>';

/* One board in el; close() saves what is still to save and lets go of everything. */
function boardMount(name,el){
    el.innerHTML='<div class="board"><canvas></canvas><div class="board-bar" role="toolbar" aria-label="Canvas">'
      +'<button type="button" class="board-close" data-act="chat">‹ Chat</button>'
      +'<button type="button" data-tool="pen" title="Pen" aria-label="Pen">'+boardIcon('pen')+'</button><button type="button" data-tool="eraser" title="Eraser" aria-label="Eraser">'+boardIcon('eraser')+'</button><span class="sep"></span>'
      +boardColors.map((c,i)=>'<button type="button" class="swatch" data-color="'+i+'" title="Colour '+(i+1)+'" aria-label="Colour '+(i+1)+'" style="--c:'+c+'"></button>').join('')+'<span class="sep"></span>'
      +'<button type="button" data-act="undo" title="Undo" aria-label="Undo">'+boardIcon('undo')+'</button><button type="button" data-act="redo" title="Redo" aria-label="Redo">'+boardIcon('redo')+'</button>'
      +'<button type="button" data-act="clear" title="Clear" aria-label="Clear">'+boardIcon('clear')+'</button><span class="sep"></span>'
      +'<button type="button" data-act="send" title="Add to message" aria-label="Add to message">'+boardIcon('send')+'<span>Add to message</span></button></div><p class="board-note" role="status" hidden></p></div>';
    const root=el.firstChild,cv=root.querySelector('canvas'),ctx=cv.getContext('2d'),note=root.querySelector('.board-note');
    const say=t=>{note.textContent=t;note.hidden=!t};
    const unsent=new Set(),ids=()=>new Set(b.strokes.map(s=>s.id)),url='/api/board/'+encodeURIComponent(name);/* unsent: strokes the hub has not confirmed */
    const b={name,ready:false,stale:true,strokes:[],view:{x:0,y:0,z:1},tool:'pen',color:0,undo:[],redo:[],live:null,saved:Promise.resolve()};
    let dpr=1;
    b.draw=()=>{const w=cv.clientWidth,h=cv.clientHeight;dpr=devicePixelRatio||1;if(cv.width!==Math.round(w*dpr)||cv.height!==Math.round(h*dpr)){cv.width=Math.round(w*dpr);cv.height=Math.round(h*dpr)}
      ctx.setTransform(1,0,0,1,0,0);ctx.fillStyle='#fff';ctx.fillRect(0,0,cv.width,cv.height);
      const v=b.view;ctx.setTransform(dpr*v.z,0,0,dpr*v.z,dpr*v.x,dpr*v.y);for(const s of b.strokes)boardPath(ctx,s);if(b.live)boardPath(ctx,b.live,false)};
    const world=e=>{const r=cv.getBoundingClientRect(),v=b.view;return[(e.clientX-r.left-v.x)/v.z,(e.clientY-r.top-v.y)/v.z]};
    /* Saving: each finished stroke is appended at once; the whole board and its PNG follow a moment later (autosave). */
    let saveTimer=0;const saveSoon=()=>{clearTimeout(saveTimer);saveTimer=setTimeout(()=>void saveNow(),800)};
    const saveNow=()=>{clearTimeout(saveTimer);saveTimer=0;return b.saved=b.saved.then(async()=>{if(b.stale)await read();const sent=b.strokes;
      b.png=(await api(url,{method:'POST',body:JSON.stringify({strokes:sent,png:boardPng(sent),from:boardPage})})).png;for(const x of sent)unsent.delete(x.id);say('')}).catch(e=>say('Not saved: '+(e?.message||e)))};
    /* A stroke of another page: also in the undo steps, so undo here never takes it away. */
    b.put=x=>{for(const l of [b.strokes,...b.undo,...b.redo])if(!l.some(y=>y.id===x.id))l.push(x)};
    /* The hub's list, plus what was drawn here after known was taken or never arrived there, minus what was erased here after it. */
    b.take=(list,known=ids())=>{const there=new Set(list.map(x=>x.id));b.strokes=b.strokes.filter(x=>there.has(x.id)||unsent.has(x.id)||!known.has(x.id));for(const x of list)if(!known.has(x.id))b.put(x)};
    async function read(){const known=ids(),r=await api(url);b.take(r.strokes||[],known);
      b.png=r.png;b.stale=false;b.ready=true;say('');b.draw();if(unsent.size)saveSoon()}
    const remember=()=>{b.undo.push(b.strokes.slice());if(b.undo.length>200)b.undo.shift();b.redo=[]};
    const changed=()=>{b.draw();saveSoon()};
    const setAll=next=>{b.strokes=next;b.draw();void saveNow()};
    const act={undo(){if(!b.undo.length)return;b.redo.push(b.strokes);setAll(b.undo.pop())},redo(){if(!b.redo.length)return;b.undo.push(b.strokes);setAll(b.redo.pop())},
      clear(){if(!b.strokes.length)return;remember();setAll([])},
      chat(){ws.toggleInspector(false)},
      /* The picture's path goes into the message, so the session's Pi can read it. */
      async send(){if(!b.strokes.length)return;await saveNow();if(!b.png)return;const box=$('input');box.value+=(box.value&&!/\s$/.test(box.value)?' ':'')+b.png+' ';box.dispatchEvent(new Event('input'));if(inspOverlay())act.chat();box.focus()}};
    b.act=act;
    const paint=()=>{root.querySelectorAll('[data-tool]').forEach(x=>x.setAttribute('aria-pressed',x.dataset.tool===b.tool));root.querySelectorAll('[data-color]').forEach(x=>x.setAttribute('aria-pressed',+x.dataset.color===b.color))};
    root.querySelector('.board-bar').onclick=e=>{const x=e.target.closest('button');if(!x||!b.ready&&x.dataset.act&&x.dataset.act!=='chat')return;if(x.dataset.tool)b.tool=x.dataset.tool;if(x.dataset.color){b.color=+x.dataset.color;b.tool='pen'}if(x.dataset.act)void act[x.dataset.act]();paint()};paint();
    /* Pointers: one pen, mouse or finger draws (or erases); a second finger turns it into pan and zoom; space+drag pans. */
    const pts=new Map();let gesture=null,space=false,panFrom=null,erased=false;
    const erase=p=>{const r=10/b.view.z,keep=b.strokes.filter(s=>!s.pts.some(q=>Math.hypot(q[0]-p[0],q[1]-p[1])<r+s.size/2));if(keep.length!==b.strokes.length){if(!erased){remember();erased=true}b.strokes=keep;b.draw()}};
    const pinch=()=>{const [a,c]=[...pts.values()];return{mx:(a.x+c.x)/2,my:(a.y+c.y)/2,d:Math.hypot(a.x-c.x,a.y-c.y)||1}};
    /* On the phone a finger on the inspector closes it (gestures): not from here. */cv.addEventListener('touchstart',e=>e.stopPropagation(),{passive:true});
    cv.addEventListener('pointerdown',e=>{e.preventDefault();if(!b.ready)return;document.activeElement?.blur?.();try{cv.setPointerCapture(e.pointerId)}catch{}pts.set(e.pointerId,{x:e.clientX,y:e.clientY,type:e.pointerType});
      if(pts.size===2&&[...pts.values()].every(p=>p.type==='touch')){b.live=null;erased=false;const r=cv.getBoundingClientRect(),g=pinch();gesture={...g,v:{...b.view},left:r.left,top:r.top};b.draw();return}
      if(pts.size>1)return;
      if(space||e.button===1){panFrom={x:e.clientX,y:e.clientY,v:{...b.view}};return}
      if(b.tool==='eraser'){erased=false;erase(world(e));return}
      const pen=e.pointerType==='pen';b.live={id:boardPage.slice(0,8)+'-'+Date.now().toString(36)+Math.random().toString(36).slice(2,6),color:boardColors[b.color],size:pen?7:6,pen,pts:[[...world(e),pen?e.pressure||0.5:0.5]]};b.draw()});
    cv.addEventListener('pointermove',e=>{const p=pts.get(e.pointerId);if(!p)return;p.x=e.clientX;p.y=e.clientY;
      if(gesture&&pts.size===2){const g=pinch(),z=Math.min(8,Math.max(0.2,gesture.v.z*g.d/gesture.d)),ax=gesture.mx-gesture.left,ay=gesture.my-gesture.top;
        b.view={z,x:g.mx-gesture.left-(ax-gesture.v.x)*z/gesture.v.z,y:g.my-gesture.top-(ay-gesture.v.y)*z/gesture.v.z};b.draw();return}
      if(panFrom){b.view={...panFrom.v,x:panFrom.v.x+e.clientX-panFrom.x,y:panFrom.v.y+e.clientY-panFrom.y};b.draw();return}
      if(b.tool==='eraser'&&pts.size===1){erase(world(e));return}
      if(!b.live)return;const co=e.getCoalescedEvents?.();for(const c of co?.length?co:[e])b.live.pts.push([...world(c),b.live.pen?c.pressure||0.5:0.5]);b.draw()});
    const up=e=>{if(!pts.delete(e.pointerId))return;
      if(gesture){if(pts.size<2)gesture=null;return}
      if(panFrom){panFrom=null;return}
      if(erased){erased=false;void saveNow();return}
      const s=b.live;b.live=null;if(!s)return;remember();b.strokes.push(s);unsent.add(s.id);changed();
      api(url+'/stroke',{method:'POST',body:JSON.stringify({stroke:s,from:boardPage})}).then(()=>unsent.delete(s.id),()=>{})};
    cv.addEventListener('pointerup',up);cv.addEventListener('pointercancel',up);
    /* Mac: the wheel pans, pinch (ctrl+wheel) zooms at the cursor. */
    cv.addEventListener('wheel',e=>{e.preventDefault();const v=b.view;if(e.ctrlKey){const r=cv.getBoundingClientRect(),ax=e.clientX-r.left,ay=e.clientY-r.top,z=Math.min(8,Math.max(0.2,v.z*Math.exp(-e.deltaY/200)));
      b.view={z,x:ax-(ax-v.x)*z/v.z,y:ay-(ay-v.y)*z/v.z}}else b.view={...v,x:v.x-e.deltaX,y:v.y-e.deltaY};b.draw()},{passive:false});
    const kd=e=>{if(e.target.closest?.('input,textarea,[contenteditable]'))return;if(e.code==='Space'&&!e.repeat&&e.target===document.body){space=true;root.classList.add('panning');e.preventDefault()}
      if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='z'){e.preventDefault();e.shiftKey?act.redo():act.undo()}};
    const ku=e=>{if(e.code==='Space'){space=false;root.classList.remove('panning')}};
    addEventListener('keydown',kd);addEventListener('keyup',ku);
    const ro=new ResizeObserver(()=>b.draw());ro.observe(cv);
    /* Nothing can be drawn before the saved strokes are here: the next save would replace them. */
    let loading;b.load=()=>{if(!b.ready)say('Loading…');return loading??=b.saved=b.saved.then(read).catch(e=>{if(!b.ready)say('The canvas did not load: '+(e?.message||e)+'. Tap to try again.')}).finally(()=>{loading=undefined})};
    note.onclick=()=>{if(!b.ready)void b.load()};void b.load();
    b.close=()=>{if(saveTimer)void saveNow();ro.disconnect();removeEventListener('keydown',kd);removeEventListener('keyup',ku);el.textContent=''};
    return b}
/* The section: the board of the session shown, only while its tab is open. */
{const box=document.createElement('div');box.className='board-box';inspSection('canvas','Canvas','inspCanvas',box);$('inspCanvas').hidden=false;
let on=false,alone=false;const follow=()=>{const sid=on&&!newChat&&active||'',name=sid?('session-'+sid).replace(/[^A-Za-z0-9_-]/g,'-').slice(0,60):'';
  document.body.classList.toggle('insp-canvas',on&&alone);if(name===(board?.name||''))return;board?.close();board=name?boardMount(name,box):null};
hooks.on('inspector',(open,tab)=>{const t=inspCfgTab(tab),keys=t?inspKeys(t):[];on=open&&keys.includes('canvas');alone=keys.length===1;follow()});hooks.on('list',follow);wsWatch(follow)}
`;
