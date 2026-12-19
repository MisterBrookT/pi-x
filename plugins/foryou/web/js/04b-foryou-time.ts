// Phone page script, verbatim, in page order (split, brook 11-10).
// Shared by both pages (brook 12-19): the new page adds it after term/script/06-details.ts too.
export default String.raw` const fyAgo=t=>{const m=Math.round((Date.now()-Date.parse(t))/60000);return m<1?'now':m<60?m+' min ago':m<1440?Math.round(m/60)+' h ago':Math.round(m/1440)+' d ago'}; const fyDay=t=>new Date(t.length===10?t+'T12:00':t).toLocaleDateString([], {month:'short',day:'numeric'}); const fyClock=t=>new Date(t).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'}); const FYG={wechat:'<path d="M9.5 5C5.9 5 3 7.4 3 10.4c0 1.7.9 3.2 2.4 4.2L5 17l2.6-1.4c.6.2 1.2.3 1.9.3"/><path d="M15 9.5c3.3 0 6 2.1 6 4.8 0 1.5-.8 2.8-2.1 3.7l.4 2-2.3-1.2c-.6.2-1.3.3-2 .3-3.3 0-6-2.1-6-4.8s2.7-4.8 6-4.8z"/>',feishu:'<path d="M4 11l16-6-5 15-3.5-6.5z"/><path d="M11.5 13.5L20 5"/>',dingtalk:'<path d="M5 6c5 .5 10 2 13 4-2 1-4 1.5-6 1.6l3 2.4-6.5 5 1.6-4.5C7 14 5.5 11 5 6z"/>',mail:'<rect x="3.5" y="6" width="17" height="12" rx="2"/><path d="M4 7l8 6 8-6"/>'};FYG.gmail=FYG.mail;
const FYN={wechat:'WeChat',feishu:'Feishu',dingtalk:'DingTalk',gmail:'Gmail',mail:'Mail'};
/* Shared 4u helpers: the source glyph, links, times, the busy line (the 4u card renderers that used them are gone, brook 12-05). */
const fySrc=i=>FYG[i.kind]?'<span class="fy-src '+esc(i.kind)+'" role="img" aria-label="'+FYN[i.kind]+'"><svg viewBox="0 0 24 24" aria-hidden="true">'+FYG[i.kind]+'</svg></span>':'<span class="fy-src '+esc(i.kind||'')+'" role="img" aria-label="'+esc(i.source||'Phi')+'">'+esc((i.source||'P').slice(0,1))+'</span>';
const fyReplied={};
const fyLink=t=>esc(t).replace(/https?:\/\/[^\s<]+/g,u=>'<a href="'+u+'" target="_blank" rel="noopener">'+(u.replace(/^https?:\/\//,'').slice(0,32))+'</a>');
const fyTs=t=>{const d=/^\d{4}-\d\d-\d\d$/.test(t)?Date.parse(t+'T12:00'):Date.parse(t);return Number.isFinite(d)?d:0};

let fyPre=null;/* A picked card goes into the input, not sent (brook 11-03): unchanged = the pick; edited = his words; '↳' removed = a normal message. */function fyPrefill(label,title,go,own){fyPre={text:'↳ '+label+': '+String(title||'').replace(/\s+/g,' ').trim(),go,own};const i=$('input');i.value=fyPre.text;i.dispatchEvent(new Event('input',{bubbles:true}));i.focus({preventScroll:true});composerStatus('Enter sends it, or edit it first')}const fyOpen=new Set();
`;
