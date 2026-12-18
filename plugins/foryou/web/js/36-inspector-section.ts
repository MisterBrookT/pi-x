// Phone page script, verbatim, in page order: the 4u strip is the inspector's 4u section (workspace inspSection), and the
// 4u feed log is the inspector section 'feed' (brook 12-13: a section the config inspector.tabs places; was its own tab).
export default String.raw`inspSection('foryou','4u','inspFy',$('liveStrip'));
{const f=document.createElement('div');f.id='inspFeed';inspSection('feed','Feed','inspFeedSec',f)}
/* Until GET /api/inspector answers (with 4u's config defaults, plugins/foryou/config.ts), the page defaults hold 4u's parts too:
   the 4u section first in Info and a Feed tab (base cab56cae: the base defaults name no 4u part, so without this the 4u section stayed off). */{let c=inspCfg;if(!c.some(t=>t.sections.includes('foryou')))c=c.some(t=>t.name==='Info')?c.map(t=>t.name==='Info'?{...t,sections:['foryou',...t.sections]}:t):[{name:'Info',icon:'info',sections:['foryou']},...c];if(!c.some(t=>t.sections.includes('feed')))c=[...c,{name:'Feed',icon:'list',sections:['feed']}];if(c!==inspCfg)inspApply(c)}
const feedTab=()=>typeof inspTabOf==='function'?inspTabOf('feed'):undefined;
hooks.on('inspNoSession',tab=>!!tab&&tab===feedTab());
hooks.on('inspector',(open,tab)=>{const on=open&&!!feedTab()&&tab===feedTab();document.body.classList.toggle('feed-open',on);if(on&&!$('inspFeed').querySelector('.lg'))$('inspFeed').innerHTML=fyLogHtml()});
keyRun.feed=()=>{const t=feedTab();if(t)inspGo({type:'toggle',tab:t})};
`;
