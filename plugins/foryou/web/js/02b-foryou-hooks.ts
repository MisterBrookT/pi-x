// Phone page script: 4u's page hooks (brook 12-10, repo split): everything the base page did for 4u, registered on the
// base hook list (core/js/01-core-api.ts hooks.on). Runs right after the base stream code, before the other 4u pieces.
export default String.raw`$('fileView').insertAdjacentHTML('beforebegin','<div class="memory-view" id="forYouPage" role="dialog" aria-labelledby="forYouTitle" hidden><header><button type="button" class="icon" id="closeForYou" aria-label="Back">‹</button><div class="title"><b>4u</b></div><button type="button" class="file-action fy-people" data-fy-people>People</button></header><section class="chat"><div class="inner foryou"><div class="fy-head"><h1 id="forYouTitle">4u</h1><p id="forYouSub"></p></div><div id="forYou"></div></div></section></div>');
let forYou={pending:[],handled:[],watching:0};let fyLoaded=false;
const fyRender=()=>renderForYou();
hooks.on('stream',ev=>ev.addEventListener("foryou",e=>{const d=JSON.parse(e.data);forYou=Array.isArray(d)?{pending:d,handled:[],watching:0}:d;fyLoaded=true;renderForYou();renderList();if(current?.id==='phi-foryou'&&$('forYouPage').hidden)renderChat(false)}));
hooks.on('offline',was=>{fyLoaded=false;if(was)renderForYou()});
hooks.on('list',()=>{if(typeof renderLive==='function')renderLive();/* 4u's question pointers follow the session list */if(!$("forYouPage").hidden)renderForYou()});
hooks.on('rowCount',s=>{if(s.id!=='phi-foryou')return '';const n=forYou.macStrip?.count||0;return '<span class="row-count"'+(n?'':' hidden')+'>'+(n||'')+'</span>'});
function fyBadge(){const n=forYou.macStrip?.count||0;const c=document.querySelector('#sessions [data-id="phi-foryou"] .row-count');if(!c)return;c.hidden=!n;c.textContent=n||''}
hooks.on('model',()=>{renderLive();fyBadge()});
hooks.on('beforeRender',()=>{const lb=document.querySelector('.ln-box,.job-un');if(lb)linesOpen=lb.open});
hooks.on('chatView',c=>{document.body.classList.toggle('fy-chatmode',c.id==='phi-foryou')});
hooks.on('waitLine',c=>{if(c.busy&&c.id==='phi-foryou')feed='closed';return c.card&&c.id!=='phi-foryou'?jobWaitLine():''});
hooks.on('card',c=>c.card&&c.id!=='phi-foryou'?jobCard():'');
hooks.on('click',e=>{const jm=e.target.closest('[data-job-more]');if(jm){const id=jm.closest('[data-job]').dataset.job;fyOpen.has(id)?fyOpen.delete(id):fyOpen.add(id);renderChat();return true}const jt=e.target.closest('[data-job-toggle]');if(jt){jobOpen=!jobOpen;renderChat();return true}const jw=e.target.closest('[data-job-where]');if(jw){const i=Number(jw.dataset.jobWhere);jobWhere=jobWhere===i?null:i;renderChat();return true}const js=e.target.closest('[data-job-step]');if(js){jobWhere=null;const k=jobCards().length;jobAt=(jobAt+Number(js.dataset.jobStep)+k)%k;renderChat();return true}const to=e.target.closest('.job-to');if(to){to.classList.add('picked');for(const b of to.closest('.job-card').querySelectorAll('button'))b.disabled=true;void answerCard('send',undefined,undefined,to.dataset.to);return true}const job=e.target.closest('[data-card]:not([data-ask-other])');if(job){job.classList.add('picked');for(const b of (job.closest('.job-card')||job.parentElement).querySelectorAll('button'))b.disabled=true;jobWhere=null;void answerCard(job.dataset.card,undefined,job.dataset.choice==null?undefined:Number(job.dataset.choice),job.dataset.to);return true}});
hooks.on('jobWrite',v=>{void answerCard('else',v)});
hooks.on('submit',text=>{if(!fyPre||!text.startsWith('↳'))return;const p=fyPre,picked=new Set(p.text.split('\n').map(l=>l.trim())),own=p.text.includes('\n')?text.split('\n').map(l=>l.trim()).filter(l=>l&&!picked.has(l)).map(l=>l.replace(/^↳\s*/,'')).join('\n').trim():text.slice(1).trim();if(text===p.text.trim()||own)return (async()=>{fyPre=null;$("input").value="";$("input").style.height="auto";updateSend();try{await(text===p.text.trim()?p.go():p.own(own))}catch(err){$("input").value=text;fyPre=p;composerStatus(err.message||'Could not send')}return true})()});
hooks.on('openView',v=>{if(v==='foryou'){openForYou();return true}});
hooks.on('cardLabel',()=>'4u card waiting');
hooks.on('filteredLink',()=>{if(typeof fyLogHtml==='function'){openFeedLog();return true}});
hooks.on('memorySeen',()=>{forYou.memoryNew=0});
hooks.on('scAvailable',id=>id==='feed'&&typeof openFeedLog==='function');
hooks.on('mentions',()=>({prefix:'foryou',label:'4u items',items:[...(forYou.pending||[]),...(forYou.onit||[])]}));
/* brook 12-13: the composer line's 4u part is one summary, '4u 32, 3 need you'; a tap opens the inspector's 4u section. */hooks.on('stripParts',c=>{const m=c?.id==='phi-foryou'&&scr('foryou'),n=m?.count||(forYou?.pending||[]).length,k=(m||(typeof fyStrip==='function'&&fyStrip())||{}).need||0;return n?[['foryou','4u '+n+(k?', '+k+' need you':'')]]:[]});
/* ⌘⇧E: ⌘⇧O is Open quickly in phi's Otty keymap (brook 12-13). */keyAdd('inspector',['feed','Feed','The 4u feed (the inspector Feed tab)','global',['Meta+Shift+KeyE'],1]);
keyAdd('clip',['foryouKeys','4u strip','Move through the 4u strip with the keys','global',['Meta+Shift+KeyY']]);
hooks.on('icon',s=>s.id==='phi-foryou'?'spark':'');
/* (moved from core/js/28-composer.ts) A tap on an unfinished row starts a message about it (the same @foryou mention the composer uses). */
$('messages').addEventListener('click',e=>{const b=e.target.closest('[data-fy-ask]');if(!b)return;const el=$("input"),tok='@foryou:'+b.dataset.fyAsk+' ';if(!el.value.includes(tok))el.value=tok+el.value;el.focus();el.selectionStart=el.selectionEnd=el.value.length;updateSend()});
hooks.on('quietCard',(t,summary)=>'<div class="msgcard mc-foryou"><div class="mc-head"><b>4u</b><small>'+summary+'</small></div><div class="mc-body plain">'+esc(t.replace(/^\[4u:[^\]]*\]\s*/,''))+'</div></div>');
`;
