// brook 12-13 (docs/agents.md "Two tiers, the board, the sidebar"): brook's sidebar on both phi pages. Group -> sessions ->
// running subagents, from the hub's board: a group is a meta session and the sessions whose parent it is.
// brook 12-14 (screenshot: "ml / ml", "learn / learn", "life / life"): the meta session's own row IS its group's header
// (the base's `head: true` level: drawn once, click opens it, its spinner and needs-you on it, a drop target), its
// sessions indented under it and each session's running subagents under that session; sessions in no group come after
// every group. The run state on the row (`phi  build: review 2/3`); no todo on rows ("so ugly", 12-14). Finished
// subagents leave; their results stay in the run. Drag a session row onto a meta session's row to set its parent.
export default String.raw`
{const top=(t,x)=>{let id=t.session?.id;for(let n=0;id&&x.parentId({session:{id}})&&n<20;n++)id=x.parentId({session:{id}});return id};
 const groupOf=(t,x)=>{const g=top(t,x);return x.board?.groups?.some(G=>G.id===g)?g:null};
 sideConfigAdd({id:'agents',label:'Groups',default:true,
  levels:[{key:groupOf,head:true}],
  nest:true,parts:['icon','name','run','asks','count','busy'],
  filter:(t,x)=>{const s=x.info(t);return !(s?.kind==='subagent'&&!(x.board.runs||[]).some(r=>r.id===s.run&&r.status==='running'))}})}
`;
