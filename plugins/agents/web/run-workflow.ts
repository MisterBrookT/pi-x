// brook 12-14 (docs/agents.md, build step 4): "Run workflow…" in the command palette (phi #297, ⌘⇧P) on both pages.
// A chat action (at 'chat'): on the new page the frame hands it to the chat tab in front, so the open session is always
// the run's parent. It lists the workflows (GET /api/agents/workflows, each with its description), asks for the goal and
// starts the run (POST /api/agents/runs). With agents.workflows off it only says "workflows are off".
export default String.raw`keyAdd('palette',['runWorkflow','Run workflow…','Start a workflow run in the hub, with this session as its parent','global',['Ctrl+Alt+KeyR'],{g:'Phi',at:'chat'}]);
if(document.documentElement.dataset.page!=='v2'){
const wfSay=t=>{if(typeof composerStatus==='function')composerStatus(t);else alert(t)};
async function wfStart(name){const goal=(prompt('Goal for '+name)||'').trim();if(!goal)return;
  try{const r=await api('/api/agents/runs',{method:'POST',body:JSON.stringify({workflow:name,goal,parent:current?.id,cwd:current?.cwd,by:'page'})});wfSay('Started '+r.id)}catch(e){wfSay(e.message||'Could not start the run')}}
keyRun.runWorkflow=()=>{if(!current)return false;void(async()=>{let w;try{w=await api('/api/agents/workflows')}catch(e){return wfSay(e.message||'The hub did not answer')}
  if(!w.on)return wfSay('Workflows are off (agents.workflows in ~/.phi/config.json)');
  const items=w.workflows.map(x=>({id:'wf:'+x.name,title:x.name+(x.description?': '+x.description:''),section:'Workflows',handler:()=>void wfStart(x.name)}));
  if(typeof paletteOpen==='function')return void paletteOpen(items.length?items:[{id:'none',title:'No workflows in workflows.config.ts',section:'',handler:()=>{}}]);
  const name=prompt('Workflow ('+w.workflows.map(x=>x.name).join(', ')+')');if(name)void wfStart(name.trim())})()}}
`;
