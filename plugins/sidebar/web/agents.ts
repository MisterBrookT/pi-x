// brook 12-13 (docs/agents.md "Two tiers, the board, the sidebar"): brook's sidebar on both phi pages. Group -> sessions ->
// running subagents: a header per group (an orchestrator and the sessions whose parent it is, from the hub's board), the
// orchestrator's row first with its sessions nested under it and each session's running subagents under that session;
// the run state on the row (`phi  build: review 2/3`) and the todo. Finished subagents leave; their results stay in the run.
// Sessions in no group stay plain rows. Drag a session row onto a group header to set its parent (phi's sideGroupDrop).
export default String.raw`
{const top=(t,x)=>{let id=t.session?.id;for(let n=0;id&&x.parentId({session:{id}})&&n<20;n++)id=x.parentId({session:{id}});return id};
 const groupOf=(t,x)=>{const g=top(t,x);return x.board?.groups?.some(G=>G.id===g)?g:null};
 sideConfigAdd({id:'agents',label:'Groups',default:true,
  levels:[{key:groupOf,header:(g,list,x)=>{const s=x.board.sessions.find(s=>s.id===g),needs=(x.board.needs||[]).filter(n=>n.session&&list.some(t=>t.session?.id===n.session)).length;
    return{label:s?.name||g,parts:needs?[{k:'asks',text:needs+' need you'}]:[]}}}],
  nest:true,parts:['icon','name','run','todo','count','busy'],
  filter:(t,x)=>{const s=x.info(t);return !(s?.kind==='subagent'&&!(x.board.runs||[]).some(r=>r.id===s.run&&r.status==='running'))}})}
`;
