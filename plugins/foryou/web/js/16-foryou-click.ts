// Phone page script, verbatim, in page order (split, brook 11-10).
// brook 12-19: Do it, reply and Close call the shared helpers (07e-foryou-act.ts), the same as the new page's inspector.
export default String.raw`const fyClick=async e=>{if(e.target.closest("a"))return;const tlm=e.target.closest('[data-tl-more]');if(tlm)return fyToggleMore(tlm);const tll=e.target.closest('[data-tl-line]');if(tll){fyLine=tll.dataset.tlLine;fyRender();return}const bk=e.target.closest("[data-fy-back]");if(bk){fyDetail=null;fyDetailWas=false;fyRender();return}
const cm=e.target.closest("[data-fy-comment]");if(cm){const box=cm.closest("[data-fy]"),id=box.dataset.fy,text=box.querySelector('textarea').value.trim();if(!text)return;cm.disabled=true;try{await fyAct(id,{text,session:current?.id})}catch(err){cm.disabled=false;composerStatus(err.message||'Could not send')}return}
const dt=e.target.closest("[data-fy-detail]");if(dt&&(dt.tagName==='BUTTON'||!e.target.closest("button,textarea"))&&dt.dataset.fyDetail){fyOpenDetail(dt.dataset.fyDetail);fyRender();(document.getElementById('chat')||{}).scrollTop=0;$("forYouPage").scrollTop=0;return}
/* Do it goes into the input first (brook 11-03): Enter sends it as is, his edit sends his words. */
const fdo=e.target.closest("[data-fy-do]");if(fdo){const id=fdo.closest("[data-fy]").dataset.fy,label=fdo.textContent.trim()||'Do it';fyPrefill(label,fyItem(id)?.title||'',()=>fyAct(id,{label,session:current?.id}),t=>fyAct(id,{text:t,session:current?.id}));return}
const o=e.target.closest("[data-fy-open]");if(o){setForYou(false);return void open(o.dataset.fyOpen)}const b=e.target.closest("[data-fy-act]");if(!b)return;const id=b.closest("[data-fy]").dataset.fy;b.parentNode.querySelectorAll('button').forEach(x=>x.disabled=true);try{await fyClose(id)}catch(err){composerStatus(err.message||'Could not do that');b.parentNode.querySelectorAll('button').forEach(x=>x.disabled=false)}}; $("forYou").onclick=fyClick;
$("messages").addEventListener("click",e=>{if(e.target.closest(".fy-feed"))fyClick(e)});
// Long-press a session row for the same Close/Delete menu as its ⋯ button.
`;
