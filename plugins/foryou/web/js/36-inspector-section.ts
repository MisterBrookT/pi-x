// Phone page script, verbatim, in page order: the 4u strip is the inspector's 4u section (workspace inspSection), and the
// 4u feed log is the inspector's Feed tab (brook 12-04), added through the page hooks.
export default String.raw`inspSection('foryou','4u','inspFy',$('liveStrip'));
INSP_TABS.push('feed');insp.querySelector('.insp-tabs').insertAdjacentHTML('beforeend','<button type="button" role="tab" data-insp-tab="feed">Feed</button>');insp.querySelector('.insp-tabs').insertAdjacentHTML('afterend','<div id="inspFeed" hidden></div>');
hooks.on('inspNoSession',tab=>tab==='feed');
hooks.on('inspector',(open,tab)=>{document.body.classList.toggle('feed-open',open&&tab==='feed');$('inspFeed').hidden=tab!=='feed';if(open&&tab==='feed'&&!$('inspFeed').querySelector('.lg'))$('inspFeed').innerHTML=fyLogHtml()});
keyRun.feed=()=>inspGo({type:'toggle',tab:'feed'});
`;
