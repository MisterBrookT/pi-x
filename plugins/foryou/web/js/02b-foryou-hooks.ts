// Phone page script: 4u's page hooks (brook 12-10, repo split): everything the base page did for 4u, registered on the
// base hook list (core/js/01-core-api.ts hooks.on). Runs right after the base stream code, before the other 4u pieces.
export default String.raw`$('fileView').insertAdjacentHTML('beforebegin','<div class="memory-view" id="forYouPage" role="dialog" aria-labelledby="forYouTitle" hidden><header><button type="button" class="icon" id="closeForYou" aria-label="Back">‹</button><div class="title"><b>4u</b></div><button type="button" class="file-action fy-people" data-fy-people>People</button></header><section class="chat"><div class="inner foryou"><div class="fy-head"><h1 id="forYouTitle">4u</h1><p id="forYouSub"></p></div><div id="forYou"></div></div></section></div>');
let forYou={pending:[],handled:[],watching:0};let fyLoaded=false;
/* 4u = a feed of posts. Chat is 4u's main view (brook 12-02: the top-right Feed/Chat pill is gone); the feed opens from its log/links. */
let fyChat=true;
const fyRender=()=>{renderForYou();if(current?.id==='phi-foryou'&&!fyChat)renderChat(true)};
hooks.on('stream',ev=>ev.addEventListener("foryou",e=>{const d=JSON.parse(e.data);forYou=Array.isArray(d)?{pending:d,handled:[],watching:0}:d;fyLoaded=true;renderForYou();renderList();if(current?.id==='phi-foryou'&&$('forYouPage').hidden)renderChat(false)}));
hooks.on('offline',was=>{fyLoaded=false;if(was)renderForYou()});
hooks.on('list',()=>{if(typeof renderLive==='function')renderLive();/* 4u's question pointers follow the session list */if(!$("forYouPage").hidden)renderForYou()});
hooks.on('rowCount',s=>{if(s.id!=='phi-foryou')return '';const n=forYou.macStrip?.count||0;return '<span class="row-count"'+(n?'':' hidden')+'>'+(n||'')+'</span>'});
function fyBadge(){const n=forYou.macStrip?.count||0;const c=document.querySelector('#sessions [data-id="phi-foryou"] .row-count');if(!c)return;c.hidden=!n;c.textContent=n||''}
hooks.on('model',()=>{renderLive();fyBadge()});
hooks.on('beforeRender',()=>{const lb=document.querySelector('.ln-box,.job-un');if(lb)linesOpen=lb.open});
hooks.on('chatView',c=>{const fyHere=c.id==='phi-foryou',fyWas=document.body.classList.contains('fy-feedmode');document.body.classList.toggle('fy-feedmode',fyHere&&!fyChat);document.body.classList.toggle('fy-chatmode',fyHere&&fyChat);
if(!fyHere||fyChat)return;return {top:!fyWas,html:(current.question?askCard(current.question):current.busy?fyStatus():'')/* brook 11-17: a pending question shows in the feed view too (4u reopens in the view he left). */+'<div class="fy-feed fy-only" id="fyFeed" data-key="fy-feed">'+fyFeedHtml(true)+'</div>'}});
hooks.on('waitLine',c=>{if(c.busy&&c.id==='phi-foryou')feed='closed';return c.card&&c.id!=='phi-foryou'?jobWaitLine():''});
hooks.on('card',c=>c.card&&c.id!=='phi-foryou'?jobCard():'');
hooks.on('click',e=>{const jm=e.target.closest('[data-job-more]');if(jm){const id=jm.closest('[data-job]').dataset.job;fyOpen.has(id)?fyOpen.delete(id):fyOpen.add(id);renderChat();return true}const jt=e.target.closest('[data-job-toggle]');if(jt){jobOpen=!jobOpen;renderChat();return true}const jw=e.target.closest('[data-job-where]');if(jw){const i=Number(jw.dataset.jobWhere);jobWhere=jobWhere===i?null:i;renderChat();return true}const js=e.target.closest('[data-job-step]');if(js){jobWhere=null;const k=jobCards().length;jobAt=(jobAt+Number(js.dataset.jobStep)+k)%k;renderChat();return true}const to=e.target.closest('.job-to');if(to){to.classList.add('picked');for(const b of to.closest('.job-card').querySelectorAll('button'))b.disabled=true;void answerCard('send',undefined,undefined,to.dataset.to);return true}const job=e.target.closest('[data-card]:not([data-ask-other])');if(job){job.classList.add('picked');for(const b of (job.closest('.job-card')||job.parentElement).querySelectorAll('button'))b.disabled=true;jobWhere=null;void answerCard(job.dataset.card,undefined,job.dataset.choice==null?undefined:Number(job.dataset.choice),job.dataset.to);return true}});
hooks.on('jobWrite',v=>{void answerCard('else',v)});
hooks.on('submit',text=>{if(!fyPre||!text.startsWith('↳'))return;const p=fyPre,picked=new Set(p.text.split('\n').map(l=>l.trim())),own=p.text.includes('\n')?text.split('\n').map(l=>l.trim()).filter(l=>l&&!picked.has(l)).map(l=>l.replace(/^↳\s*/,'')).join('\n').trim():text.slice(1).trim();if(text===p.text.trim()||own)return (async()=>{fyPre=null;$("input").value="";$("input").style.height="auto";updateSend();try{await(text===p.text.trim()?p.go():p.own(own))}catch(err){$("input").value=text;fyPre=p;composerStatus(err.message||'Could not send')}return true})()});
hooks.on('swOpen',()=>openForYou());
hooks.on('filteredLink',()=>{if(typeof fyLogHtml==='function'){openFeedLog();return true}});
hooks.on('memorySeen',()=>{forYou.memoryNew=0});
hooks.on('scAvailable',id=>id==='feed'&&typeof openFeedLog==='function');
hooks.on('mentions',()=>[...(forYou.pending||[]),...(forYou.onit||[])]);
hooks.on('stripCount',c=>(c?.id==='phi-foryou'&&scr('foryou')?.count)||(forYou?.pending||[]).length);
keyAdd('inspector',['feed','Feed','The 4u feed (the inspector Feed tab)','global',['Mod+Shift+KeyO'],1]);
`;
