// @area models @speed pr
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
process.env.PHI_HOME=mkdtempSync(join(tmpdir(),'phi-chain-isolated-'));
// Context cap applies to scoped models only (brook 11-15): scope everything here so the cap tests see it.
process.env.PI_CODING_AGENT_DIR=mkdtempSync(join(tmpdir(),'phi-chain-agent-')); writeFileSync(join(process.env.PI_CODING_AGENT_DIR,'settings.json'),JSON.stringify({enabledModels:['*']}));
// brook 11-09: one Claude account here, so a quota error on it moves the global route to the next model.
writeFileSync(join(process.env.PHI_HOME,'config.json'),JSON.stringify({accounts:[{id:'own',label:'own'},{id:'cx',label:'cx',provider:'codex',dir:process.env.PHI_HOME}]}));writeFileSync(join(process.env.PHI_HOME,'auth.json'),'{}');
import test from 'node:test';
import assert from 'node:assert/strict';
import register, { config, limited, DEFAULT_CHAIN, capContext } from '../../plugins/account/chain.ts';
import { piSession, call, say } from '../helpers/pi-session.mjs';
import { accountOrder, reportAnswer } from '../../plugins/account/route-log.ts';
import { logRead as __lr, logClear as __lc } from "../../plugins/core/phidb.ts";
import { phiState } from "../helpers/phi-state.mjs";
const routeEvents = h => __lr("route-event", 0, h).map(r => r.data);
// Auto's order is the spec's provider order, each as its role model (core/models.ts main/fallback, config.json `models`).
const order = ([main, fallback]) => { const f=join(process.env.PHI_HOME,'config.json'), c=existsSync(f)?JSON.parse(readFileSync(f,'utf8')):{}; const ref=m=>{const i=m.indexOf('/');return {provider:m.slice(0,i),family:'x',version:m.slice(i+1)}}; if(main) c.models={main:ref(main),...(fallback?{fallback:ref(fallback)}:{})}; else delete c.models; writeFileSync(f,JSON.stringify(c)); };
// The fake stream stands in for the provider's account layer: the first account in order answers with a limit or login failure.
const fam=model=>model.provider.includes('codex')?'codex':'claude';
const firstOf=(model,options)=>accountOrder(`${model.provider}/${model.id}`,fam(model),options?.sessionId)[0];
const authHit=(model,options)=>{ const id=firstOf(model,options); if(id) reportAnswer(`${model.provider}/${model.id}`,fam(model),options?.sessionId,id,{kind:'auth',scope:'account',reason:'unauthorized'},{status:401}); return id; };
const limitHit=(model,options)=>{ const id=firstOf(model,options); if(id) reportAnswer(`${model.provider}/${model.id}`,fam(model),options?.sessionId,id,{kind:'limit',scope:'model'}); };

test('caps scoped models at >=200K only (brook 11-15 "smaller than 200k, no need ... only for scoped model")',async()=>{
 const { setScope, contextLimit } = await import('../../plugins/account/context-cap.ts'); const CONTEXT_LIMIT=contextLimit();
 setScope(['phi-anthropic/claude-opus-5-5','phi-codex/*']);
 assert.equal(capContext({provider:'phi-anthropic',id:'claude-opus-5-5',contextWindow:1000000}).contextWindow,CONTEXT_LIMIT);
 assert.equal(capContext({provider:'phi-anthropic',id:'claude-opus-5-5',contextWindow:200000}).contextWindow,200000,'brook 11-15 "minimal (maxcontext, 220k)": never raised');
 assert.equal(capContext({provider:'phi-codex',id:'gpt-x',contextWindow:400000}).contextWindow,CONTEXT_LIMIT,'glob scope');
 assert.equal(capContext({provider:'phi-anthropic',id:'claude-opus-5-5',contextWindow:128000}).contextWindow,128000,'smaller kept');
 assert.equal(capContext({provider:'other',id:'big',contextWindow:1000000}).contextWindow,1000000,'unscoped kept');
});

// brook 12-06: Auto's order is config.json routing.provider.auto_order (default claude, codex), each provider as its role
// model (Opus 5.5, the newest sol). There is no per-session scoped list any more: it duplicated the provider order.
test('model order: the spec provider order, each as its role model; no per-session list', () => {
 assert.deepEqual(DEFAULT_CHAIN, ['phi-anthropic/claude-opus-5-5','phi-codex/gpt-6.2-sol']);
 assert.deepEqual(config().chain, DEFAULT_CHAIN);
 const cfg=join(process.env.PHI_HOME,'config.json'), was=existsSync(cfg)?readFileSync(cfg,'utf8'):undefined;
 writeFileSync(cfg,JSON.stringify({...(was?JSON.parse(was):{}),routing:{provider:{auto_order:['codex','claude'],switch_when_locked_out:false},account:{keep_while_working:true,spread_new_session:true,spread_new_subagent:true,next_on_limit:true,skip_below_percent:5}}}));
 try { assert.deepEqual(config().chain, [...DEFAULT_CHAIN].reverse()); } finally { if(was===undefined) rmSync(cfg); else writeFileSync(cfg,was); }
 assert.ok(limited('phi-anthropic: no Claude account ready (see claude-route)')); assert.ok(limited('429')); assert.ok(limited('account left=0')); assert.ok(!limited('connection reset'));
});

test('one failed entry makes exactly one hop; user and tool results are not edited or resent; after the last model Auto stops and says so', async () => {
 for(const f of ['route.json']) rmSync(join(process.env.PHI_HOME,f),{force:true}); __lc('route-event');
 const handlers={}, sends=[], models=DEFAULT_CHAIN.map(k=>{const [provider,id]=k.split('/');return {provider,id};});
 let model={provider:'phi-auto',id:'auto'}, switches=[], vm;
 register({on:(n,f)=>handlers[n]=f,registerVirtualModel:v=>vm=v,sendMessage:m=>sends.push(m),setModel:async m=>{model=m;switches.push(m);return true;}});
 const ctx={get model(){return model;},sessionManager:{getSessionId:()=>'s1'},modelRegistry:{find:(p,id)=>models.find(m=>m.provider===p&&m.id===id)}};
 // One Auto request that the provider answers with a quota error on `account`: route, attempt, receipt, error turn, settle.
 const quota=async(account,entry,errorMessage='429')=>{
  const routed=vm.route({},ctx).model;
  assert.equal(accountOrder(`${routed.provider}/${routed.id}`,fam(routed),'s1')[0],account,'the account layer starts on this account');
  reportAnswer(`${routed.provider}/${routed.id}`,fam(routed),'s1',account,{kind:'limit',scope:'model'});
  handlers.turn_end({message:{role:'assistant',stopReason:'error',errorMessage},messageEntryId:entry},ctx);
  return [`${routed.provider}/${routed.id}`, await handlers.agent_before_settle({outcome:'error'},ctx)];
 };
 await handlers.before_agent_start({},ctx);
 let [from,r]=await quota('own','failed','429 secret-token');
 assert.equal(from,DEFAULT_CHAIN[0]);
 assert.deepEqual(r.entries[0],{type:'context_edit',targetId:'failed',replacement:null});
 assert.deepEqual(r.entries[1].data,{effective:DEFAULT_CHAIN[1]});
 assert.equal(r.continue,true); assert.equal(r.entries[2].customType,'phi-model-chain'); assert.equal(r.entries[2].content,'Auto switched to gpt-6.2-sol');
 assert.equal(await handlers.agent_before_settle({outcome:'error'},ctx),undefined,'one hop per failure');
 assert.ok(!JSON.stringify(r).includes('secret-token'));
 [from,r]=await quota('cx','failed2');
 assert.equal(from,DEFAULT_CHAIN[1]);
 assert.equal(r.continue,undefined,'nothing after the last model');
 assert.deepEqual(r.entries.map(e=>e.customType),['phi-model-chain']); assert.match(r.entries[0].content,/Auto stopped/);
 assert.throws(()=>vm.route({},ctx),/Auto stopped/,'the next request fails visibly instead of trying another model');
 assert.equal(switches.length,0); assert.equal(sends.length,0); assert.equal(model.id,'auto','the selection stays Auto');
});

test('real runtime retries existing user and completed tool result, no double tool execution', {timeout:20000}, async t=>{
 // Use three real catalog models under the required provider families, registering aliases with test-only credentials.
 for(const f of ['route.json']) rmSync(join(process.env.PHI_HOME,f),{force:true}); __lc('route-event');
 writeFileSync(join(process.env.PHI_HOME,'config.json'),JSON.stringify({accounts:[{id:'own',label:'own'},{id:'cx',label:'cx',provider:'codex',dir:process.env.PHI_HOME}]}));writeFileSync(join(process.env.PHI_HOME,'auth.json'),'{}');
 const chain=['anthropic/claude-opus-4-6','anthropic/claude-sonnet-4-6','openai-codex/gpt-5.3-codex'];
 const scoped=list=>order(list); t.after(()=>order([]));
 let calls=0;
 // Fresh quota state: the previous test cooled the only Claude account.
 writeFileSync(join(process.env.PHI_HOME,'accounts-usage.json'),'{}');
 const setup=pi=>{
  pi.registerProvider('openai-codex',{api:'openai-completions',baseUrl:'https://example.invalid',apiKey:'test',models:[{id:'gpt-5.3-codex',name:'codex test',reasoning:false,input:['text'],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:500000,maxTokens:1000}]});
  pi.registerProvider('deepseek-official',{api:'openai-completions',baseUrl:'https://example.invalid',apiKey:'test',models:[{id:'test',name:'test',reasoning:false,input:['text'],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:1000000,maxTokens:1000}]});
  register(pi);
 };
 const h=await piSession(t,({index,model,options})=>{
  calls++;
  if(index===0)return call('bash',{command:'printf saved-tool-result'});
  if(index===1){ limitHit(model,options); throw new Error('429 rate limit'); }
  return say('done');
 },{extensions:[setup]});
 // The helper chooses the first Anthropic catalog model; adapt the configured first entry to it.
 const first=h.session.modelRuntime.getModels('anthropic')[0];
 scoped([`${first.provider}/${first.id}`,chain[2]]);
 await h.session.reload();
 // A new Pi session starts on Auto (first in enabledModels); the helper starts on a physical model, so pick Auto here.
 await h.session.setModel(h.session.modelRuntime.getModel('phi-auto','auto'));
 await h.session.modelRuntime?.setRuntimeApiKey?.('openai-codex','test');
 await h.session.prompt('preserve-this-user-message');
 await h.until(()=>h.requests.length===3);
 await h.session.agent.waitForIdle();
 assert.equal(h.requests.length,3, 'tool call, Anthropic failure, Codex success');
 assert.equal(h.session.model.contextWindow,220000,'Auto compaction limit');
 assert.equal(h.session.model.provider,'phi-auto');
 assert.equal(h.session.model.id,'auto','selection remains Auto through physical failovers');
 assert.ok(h.session.modelRuntime.getModel('openai-codex','gpt-5.3-codex'),'physical registry preserved');
 assert.equal(h.requests.filter(r=>r.messages.some(m=>m.role==='toolResult'&&JSON.stringify(m).includes('saved-tool-result'))).length>=1,true);
 for(const r of h.requests) assert.equal(r.messages.filter(m=>m.role==='user'&&JSON.stringify(m).includes('preserve-this-user-message')).length,1);
 for(const r of h.requests.slice(2)) assert.equal(r.messages.filter(m=>m.role==='toolResult'&&JSON.stringify(m).includes('saved-tool-result')).length,1);
 assert.equal(h.sm.getBranch().filter(e=>e.type==='message'&&e.message.role==='toolResult').length,1, 'tool executes only once');
 assert.deepEqual(h.extensionErrors,[]);
 const notices=h.sm.getBranch().filter(e=>e.type==='custom_message'&&e.customType==='phi-model-chain');
 assert.equal(notices.length,1, 'one visible notice per provider hop');
 for(let i=0;i<5;i++) await h.session.prompt(`sticky turn ${i}`);
 await h.session.reload();
 for(let i=0;i<5;i++) await h.session.prompt(`after reload ${i}`);
 assert.equal(`${h.session.model.provider}/${h.session.model.id}`,'phi-auto/auto','reload keeps Auto');
 const route=h.sm.getBranch().filter(e=>e.type==='custom'&&e.customType==='phi-model-route').at(-1).data;
 assert.equal(route.effective,'openai-codex/gpt-5.3-codex');
 // The footer reads getContextUsage(); routed physical models are fresh objects per lookup and declared 1M/500K here.
 assert.equal(h.session.getContextUsage().contextWindow,220000,'footer/compaction window after failover and reload');
 for(const [p,i] of [['openai-codex','gpt-5.3-codex'],[first.provider,first.id]]){
  assert.equal(h.session.modelRuntime.getPhysicalModel(p,i).contextWindow,220000,`${p}/${i} capped`);
 }
 for(const m of h.session.modelRuntime.getModels()) if(m.provider!=='phi-auto') assert.ok(m.contextWindow<=220000,`${m.provider}/${m.id} ${m.contextWindow}: min(real, 220K) (brook 11-15)`);
 // brook 11-12 "dont lock, i can select other model": a physical pick (/model, Mac Ctrl+P) stays through a turn and a reload.
 await h.session.setModel(h.session.modelRuntime.getModel('openai-codex','gpt-5.3-codex'));
 await h.session.prompt('on the picked model');
 await h.session.reload();
 assert.equal(`${h.session.model.provider}/${h.session.model.id}`,'openai-codex/gpt-5.3-codex','a physical pick stays selected');
 assert.equal(h.session.model.contextWindow,220000,'a picked model is capped too');
 assert.equal(phiState(process.env.PHI_HOME, "route.json").provider,'openai-codex','the route moved down once');
 assert.equal(h.sm.getBranch().filter(e=>e.type==='custom_message'&&e.customType==='phi-model-chain').length,1,'later turns/reload never switch back');
});

test('session start and model picks never change the model, in brook\'s sessions and helper children (brook 11-12 "dont lock, i can select other model"; 11-10: helpers keep their launch model)', async () => {
 const auto={provider:'phi-auto',id:'auto'}, opus={provider:'phi-anthropic',id:'claude-opus-5-5'};
 const saved=process.env.PI_SUBAGENT_CHILD;
 try {
  for(const child of [undefined,'1']){
   if(child===undefined) delete process.env.PI_SUBAGENT_CHILD; else process.env.PI_SUBAGENT_CHILD=child;
   const handlers={}, set=[];
   register({on:(n,f)=>handlers[n]=f,sendMessage(){},setModel:async m=>{set.push(m);return true;}});
   const ctx={model:opus,modelRegistry:{find:p=>p==='phi-auto'?auto:undefined},ui:{}};
   for(const reason of ['startup','resume','reload']) await handlers.session_start({reason},ctx);
   await handlers.model_select?.({model:opus},ctx);
   assert.deepEqual(set,[],`PI_SUBAGENT_CHILD=${child}`);
  }
 } finally { if(saved===undefined) delete process.env.PI_SUBAGENT_CHILD; else process.env.PI_SUBAGENT_CHILD=saved; }
});

// 11-13: "phi-anthropic: no Claude account ready (Auto: this stage's accounts are used up)" after an idle wake and after a
// reload. A refusal that books no limit (empty receipt) must not move the route and must not show an error: the same
// model retries once, quietly. Real Pi runtime, both triggers.
test('real runtime: a refusal with no receipt retries the same model once, quietly, on idle wake and after reload', {timeout:30000}, async t=>{
 for(const f of ['route.json']) rmSync(join(process.env.PHI_HOME,f),{force:true}); __lc('route-event');
 writeFileSync(join(process.env.PHI_HOME,'config.json'),JSON.stringify({accounts:[{id:'own',label:'own'},{id:'cx',label:'cx',provider:'codex',dir:process.env.PHI_HOME}]}));writeFileSync(join(process.env.PHI_HOME,'auth.json'),'{}');
 writeFileSync(join(process.env.PHI_HOME,'accounts-usage.json'),'{}');
 const scoped=list=>order(list); t.after(()=>order([]));
 const refuse=new Set();
 const setup=pi=>{ pi.registerProvider('openai-codex',{api:'openai-completions',baseUrl:'https://example.invalid',apiKey:'test',models:[{id:'gpt-5.3-codex',name:'c',reasoning:false,input:['text'],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:500000,maxTokens:1000}]}); register(pi); };
 const h=await piSession(t,({index})=>{ if(refuse.has(index)) throw new Error("phi-anthropic: no Claude account ready (Auto: this stage's accounts are used up)"); return say('ok'); },{extensions:[setup]});
 const first=h.session.modelRuntime.getModels('anthropic')[0];
 scoped([`${first.provider}/${first.id}`,'openai-codex/gpt-5.3-codex']);
 await h.session.reload();
 await h.session.setModel(h.session.modelRuntime.getModel('phi-auto','auto'));
 const routeFile=join(process.env.PHI_HOME,'route.json'), readRoute=()=>phiState(process.env.PHI_HOME,'route.json'); void routeFile;
 const turn=async(label,reload)=>{
  if(reload) await h.session.reload();
  const n=h.requests.length; refuse.add(n);
  await h.session.prompt(label); await h.session.agent.waitForIdle();
  assert.equal(h.requests.length,n+2,`${label}: one quiet retry`);
  const r=readRoute(); assert.equal(`${r.provider}/${r.model}`,`${first.provider}/${first.id}`,`${label}: the route stays`);
  assert.equal(routeEvents().length,0,`${label}: nothing booked`);
 };
 await turn('idle wake',false);
 await turn('after reload',true);
 assert.equal(h.sm.getBranch().filter(e=>e.type==='custom_message'&&e.customType==='phi-model-chain').length,0,'no notice');
 const edited=new Set(h.sm.getBranch().filter(e=>e.type==='context_edit'&&e.replacement===null).map(e=>e.targetId));
 const errs=h.sm.getBranch().filter(e=>e.type==='message'&&e.message.stopReason==='error');
 assert.equal(errs.length,2); assert.ok(errs.every(e=>edited.has(e.id)),'each refusal is edited out of the context');
 assert.equal(h.sm.buildSessionProjection().entries.flatMap(e=>e.messages).filter(m=>m.stopReason==='error').length,0,'no error in what the model sees');
 // A second refusal in the same turn is shown, never looped.
 const n=h.requests.length; refuse.add(n); refuse.add(n+1);
 await h.session.prompt('twice'); await h.session.agent.waitForIdle();
 assert.equal(h.requests.length,n+2);
});

// 4u 11-13: "auth failure tries next account", "limit mid-turn switches with no error shown". Real Pi runtime: the first
// account answers 401, the turn goes on with the other account on the same model, and the model never sees the error.
test('real runtime: a login failure mid-turn moves to the next account on the same model; no error reaches the model', {timeout:30000}, async t=>{
 for(const f of ['route.json']) rmSync(join(process.env.PHI_HOME,f),{force:true}); __lc('route-event');
 const prof=join(process.env.PHI_HOME,'claude-two'); mkdirSync(prof,{recursive:true}); writeFileSync(join(prof,'.claude.json'),JSON.stringify({oauthAccount:{accountUuid:'t'}}));
 writeFileSync(join(process.env.PHI_HOME,'config.json'),JSON.stringify({accounts:[{id:'own',label:'own'},{id:'two',label:'two',configDir:prof}]}));
 writeFileSync(join(process.env.PHI_HOME,'accounts-usage.json'),'{}'); writeFileSync(join(process.env.PHI_HOME,'accounts-health.json'),'{}');
 const scoped=list=>order(list); t.after(()=>order([]));
 const tried=[];
 const h=await piSession(t,({index,model,options})=>{
  if(index===0) return call('bash',{command:'printf kept-result'});
  if(index===1){ tried.push(authHit(model,options)); throw new Error('Anthropic API error 401: {"type":"error","error":{"type":"authentication_error","message":"Invalid authentication credentials"}}'); }
  tried.push(accountOrder(`${model.provider}/${model.id}`,'claude',options?.sessionId).join());
  return say('done');
 },{extensions:[register]});
 const first=h.session.modelRuntime.getModels('anthropic')[0];
 // Only Claude accounts here; the codex step names a catalog model too so the order is valid, and has no account.
 scoped([`${first.provider}/${first.id}`,`${first.provider}/${first.id}`]);
 await h.session.reload();
 await h.session.setModel(h.session.modelRuntime.getModel('phi-auto','auto'));
 await h.session.prompt('go'); await h.until(()=>h.requests.length===3); await h.session.agent.waitForIdle();
 assert.deepEqual(tried,['own','two'],'the second request is offered only the other account');
 const log=routeEvents(process.env.PHI_HOME);
 assert.deepEqual(log.map(e=>[e.account,e.kind,e.scope]),[['own','auth','account']]);
 const notices=h.sm.getBranch().filter(e=>e.type==='custom_message'&&e.customType==='phi-model-chain').map(e=>e.content);
 assert.equal(notices.length,1); assert.match(notices[0],/^Auto: another account on /);
 const seen=h.sm.buildSessionProjection().entries.flatMap(e=>e.messages);
 assert.equal(seen.filter(m=>m.stopReason==='error').length,0,'no error in what the model sees');
 assert.equal(h.requests[2].messages.filter(m=>m.role==='toolResult').length,1,'the tool result is kept, not run again');
 assert.equal(phiState(process.env.PHI_HOME, "route.json").account,'two','the printout names the account now in use');
 assert.deepEqual(h.extensionErrors,[]);
});

// brook 11-13: "i found current footer only show auto instead of auto(fable5-2) such feeling".
test('the footer can name Auto\'s model right after a start or reload, before any request', async () => {
 const { modelLabel }=await import('../../plugins/core/model-auto.ts');
 for(const f of ['route.json']) rmSync(join(process.env.PHI_HOME,f),{force:true}); __lc('route-event');
 const handlers={}, bus={}, models=DEFAULT_CHAIN.map(k=>{const [provider,id]=k.split('/');return {provider,id,name:id};});
 register({on:(n,f)=>handlers[n]=f,registerVirtualModel:()=>{},events:{on:(n,f)=>bus[n]=f}});
 const auto={provider:'phi-auto',id:'auto'}, ask=()=>{const q={};bus['phi:auto-model:query'](q);return q.model;};
 assert.equal(modelLabel(auto,ask()??auto,'low'),'Auto, low','before the session starts there is nothing to name');
 handlers.session_start({reason:'reload'},{model:auto,modelRegistry:{find:(p,id)=>models.find(m=>m.provider===p&&m.id===id),getAll:()=>models}});
 assert.equal(modelLabel(auto,ask(),'low'),'Auto: claude-opus-5-5, low');
});

// brook 11-14: "i reload, the footer still shows the 200000? what's wrong?" The catalog object outlives /reload and kept
// the first wrap, built with the old limit. A wrap with another limit is redone, on the catalog's own methods.
test('context cap: a wrap left by older code (other limit) is replaced on reload, not stacked', async()=>{
 const { installContextCap, contextLimit } = await import('../../plugins/account/context-cap.ts'); const CONTEXT_LIMIT=contextLimit();
 class Models { getModels(){ return [{provider:'p',id:'big',contextWindow:1000000},{provider:'p',id:'small',contextWindow:200000}]; } getAllModels(){ return this.getModels(); } }
 const models=new Models(), W=Symbol.for('phi.contextCap');
 // What the old code left: own-property wrappers capping at 200K, mark true, originals not kept.
 for(const n of ['getModels','getAllModels']){ const o=models[n]; models[n]=(...a)=>o.apply(models,a).map(m=>m.contextWindow>200000?{...m,contextWindow:200000}:m); }
 models[W]=true;
 assert.equal(models.getModels()[0].contextWindow,200000,'the stale wrap');
 assert.equal(installContextCap({runtime:{models}}),true);
 assert.deepEqual(models.getModels().map(m=>m.contextWindow),[CONTEXT_LIMIT,200000],'min(real, limit): big capped, 200K kept (brook 11-15)');
 assert.equal(models.getAllModels()[0].contextWindow,CONTEXT_LIMIT);
 const f=models.getModels; installContextCap({runtime:{models}}); assert.equal(models.getModels,f,'same limit: not wrapped again');
 // A later limit change (this code's own wrap, originals kept) is replaced too.
 models[W]=123; installContextCap({runtime:{models}});
 assert.equal(models.getModels()[0].contextWindow,CONTEXT_LIMIT);
});

// brook 11-14: Opus picked by hand (from the startup list, built under the old cap) still read 200k.
test('context cap: a picked model object carrying an old cap gets the catalog value on the pick', async()=>{
 const { default: reg } = await import('../../plugins/account/chain.ts');
 const { mkdtempSync, writeFileSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
 const dir=mkdtempSync(join(tmpdir(),'cap-')), was=process.env.PI_CODING_AGENT_DIR; process.env.PI_CODING_AGENT_DIR=dir;
 writeFileSync(join(dir,'settings.json'),JSON.stringify({enabledModels:['phi-anthropic/claude-opus-5-5']}));
 const hs={}; reg({ on:(e,f)=>{(hs[e]??=[]).push(f);}, registerVirtualModel(){}, registerCommand(){}, registerTool(){}, events:{on(){},emit(){}}, sendMessage(){}, appendEntry(){} });
 const stale={provider:'phi-anthropic',id:'claude-opus-5-5',contextWindow:200000}, small={provider:'phi-anthropic',id:'claude-haiku-4-5',contextWindow:200000};
 const real=[{provider:'phi-anthropic',id:'claude-opus-5-5',contextWindow:1000000},{provider:'phi-anthropic',id:'claude-haiku-4-5',contextWindow:1000000}];
 const registry={runtime:{models:{[Symbol.for('phi.contextCap.orig')]:{getAllModels:()=>real}}}};
 for(const f of hs.model_select) f({model:stale},{modelRegistry:registry});
 for(const f of hs.model_select) f({model:small},{modelRegistry:registry});
 if(was===undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR=was;
 assert.equal(stale.contextWindow,220000); assert.equal(small.contextWindow,1000000,'brook 11-15: unscoped model keeps its real window');
});

// brook 11-14: "scoped model change should be covered to all sessions"; model switch: "all".
test('model sync: a pick or a scope change in one session reaches the others; helper children are left alone', async()=>{
 const { modelSync } = await import('../../plugins/account/model-sync.ts');
 const agentDir=process.env.PI_CODING_AGENT_DIR; process.env.PI_CODING_AGENT_DIR=mkdtempSync(join(tmpdir(),'msync-'));
 try {
 const reg={find:(p,i)=>({provider:p,id:i})};
 const mk=()=>{ const hs={}, scope=[]; const s={hs,scope,model:{provider:'phi-auto',id:'auto'}}; const pi={on:(e,f)=>{hs[e]=f;},setModel:async m=>{ const prev=s.model; s.model=m; await hs.model_select({model:m,previousModel:prev,source:'set'}); return true; }};
  s.sync=modelSync(pi,{timer:false}); s.ctx={get model(){return s.model;},modelRegistry:reg,getScopedModels:()=>scope}; return s; };
 const a=mk(), b=mk();
 await a.hs.session_start({}, a.ctx); await b.hs.session_start({}, b.ctx);
 await new Promise(r=>setTimeout(r,5));
 await a.hs.model_select({model:{provider:'phi-anthropic',id:'claude-opus-5-5'},source:'set'});
 await b.sync.tick();
 assert.equal(`${b.model.provider}/${b.model.id}`,'phi-anthropic/claude-opus-5-5','the pick reached b');
 await a.sync.tick();
 assert.equal(`${a.model.provider}/${a.model.id}`,'phi-auto/auto','a is not moved by its own pick (it was never switched in this fake)');
 await new Promise(r=>setTimeout(r,5));
 a.scope.push({model:{provider:'phi-auto',id:'auto'}},{model:{provider:'phi-codex',id:'gpt-6.1-sol'}});
 await a.sync.tick(); await b.sync.tick();
 assert.deepEqual(b.scope.map(s=>`${s.model.provider}/${s.model.id}`),['phi-auto/auto','phi-codex/gpt-6.1-sol'],'the scope reached b');
 const saved=process.env.PI_SUBAGENT_CHILD; process.env.PI_SUBAGENT_CHILD='1';
 try { const c=mk(); await c.hs.session_start?.({}, c.ctx); await c.sync.tick(); assert.equal(c.model.id,'auto','a child keeps its model'); }
 finally { if(saved===undefined) delete process.env.PI_SUBAGENT_CHILD; else process.env.PI_SUBAGENT_CHILD=saved; }
 // brook 11-14: the picker lost Fable and gpt-6.1-sol; a synced scope may add or reorder, never drop a saved picker model.
 writeFileSync(join(process.env.PI_CODING_AGENT_DIR,'settings.json'),JSON.stringify({enabledModels:['phi-auto/auto','phi-anthropic/claude-fable-5-2','phi-codex/gpt-6.1-sol']}));
 await new Promise(r=>setTimeout(r,5));
 a.scope.splice(0,a.scope.length,{model:{provider:'phi-auto',id:'auto'}});
 await a.sync.tick(); await b.sync.tick();
 assert.deepEqual(b.scope.map(s=>`${s.model.provider}/${s.model.id}`),['phi-auto/auto','phi-anthropic/claude-fable-5-2','phi-codex/gpt-6.1-sol'],'a shorter synced scope keeps every saved picker model');
 assert.deepEqual(JSON.parse(readFileSync(join(process.env.PI_CODING_AGENT_DIR,'settings.json'),'utf8')).enabledModels.length,3,'settings untouched');
 } finally { if(agentDir===undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR=agentDir; }
});

// brook 11-14 "last night I changed context to 220k, now the footer still shows 200k, seems reload changed something".
test('real runtime: after a reload and a synced pick, a stale 200k model object reads 220k again by the next turn (footer and compaction)', {timeout:30000}, async t=>{
 const h=await piSession(t,()=>say('ok'),{extensions:[register]});
 await h.session.reload();
 const first=h.session.modelRuntime.getModels('anthropic')[0];
 // The synced pick (model-sync.ts) calls pi.setModel; here the session picks the same way.
 await h.session.setModel(h.session.modelRuntime.getModel(first.provider,first.id));
 const { realWindow } = await import('../../plugins/account/context-cap.ts');
 const want=Math.min(realWindow(undefined, first) ?? first.contextWindow, 220000);
 h.session.model.contextWindow=123; // the stale object
 const r=h.session.modelRegistry, mm=r?.runtime?.models;
 await h.session.prompt('turn');
 assert.equal(h.session.model.contextWindow,want,'compaction reads min(real, 220K) (brook 11-15)');
 assert.equal(h.session.getContextUsage().contextWindow,want,'footer');
});

// brook 11-22 "i reload, still 220k": raising hub/context.json base must reach sessions without a restart, Auto included
// (the cap only lowers, and Auto was registered with the old number).
test("context limit follows edits to context-limit.json; Auto's window rises with it", async () => {
	const { mkdtempSync, writeFileSync, utimesSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const dir = mkdtempSync(join(tmpdir(), "phi-cap-")), file = join(dir, "context-limit.json"), old = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	try {
		const { contextLimit, capContext } = await import("../../plugins/account/context-cap.ts");
		writeFileSync(file, JSON.stringify({ base: 220000 })); utimesSync(file, 1, 1);
		assert.equal(contextLimit(), 220000);
		writeFileSync(file, JSON.stringify({ base: 250000 })); utimesSync(file, 2, 2);
		assert.equal(contextLimit(), 250000);
		assert.equal(capContext({ provider: "phi-auto", id: "auto", contextWindow: 220000 }).contextWindow, 250000);
	} finally { if (old === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = old; }
});

// brook 11-22: a running session whose model was first seen already capped (220k) must still rise to a raised limit.
test("context cap: a model first seen capped in place still rises when the catalog knows the real window", async (t) => {
	const { refresh, installContextCap, setScope, contextLimit } = await import("../../plugins/account/context-cap.ts");
	setScope(["px/stale-*"]);
	const lim = join(process.env.PI_CODING_AGENT_DIR, "context-limit.json"); writeFileSync(lim, JSON.stringify({ base: 250000 }));
	t.after(() => rmSync(lim, { force: true }));
	const stale = { provider: "px", id: "stale-1", contextWindow: 220000 };
	refresh(stale); // first sight: already capped
	const models = { getModels: () => [{ provider: "px", id: "stale-1", contextWindow: 1000000 }], getAllModels() { return this.getModels(); } };
	const registry = { runtime: { models } };
	installContextCap(registry);
	refresh(stale, registry);
	assert.equal(contextLimit(), 250000);
	assert.equal(stale.contextWindow, 250000);
});

// brook 11-22 "now it works. take the experience into the test": two fixes passed unit tests while his live session still
// read 220k after /reload. Lessons kept here, end to end on a real Pi session:
// 1. module state survives /reload (a number read at import; a globalThis map), so test the edit -> reload -> next turn path,
//    not just the function;
// 2. a long-lived process may have first seen the model already capped in place, so the "real window" memory starts stale;
// 3. check what the footer reads (getContextUsage), not only the model object;
// 4. the catalog can hand out the very object a cap lowered in place, so the true size must ride on that object
//    (writing this test found it: unit tests with fresh objects passed).
test("real runtime: raising context-limit.json 220k -> 250k reaches a running session after /reload, even with a stale memory", {timeout:30000}, async t=>{
 const lim=join(process.env.PI_CODING_AGENT_DIR,'context-limit.json'), set=(base,ms)=>{ writeFileSync(lim,JSON.stringify({base})); utimesSync(lim,ms,ms); };
 t.after(()=>rmSync(lim,{force:true}));
 set(220000,1);
 const h=await piSession(t,()=>say('ok'),{extensions:[register]});
 const { realWindow } = await import('../../plugins/account/context-cap.ts');
 const m=h.session.model, real=realWindow(h.session.modelRegistry,m) ?? m.contextWindow;
 assert.ok(real>250000,'the test model must be bigger than both limits');
 await h.session.prompt('turn 1');
 assert.equal(h.session.getContextUsage().contextWindow,220000,'footer before');
 // Lesson 2: the process-wide memory (survives /reload) holds the capped 220k as the model's "real" window, as in his
 // long-lived sessions; the provider's catalog still knows the true size.
 globalThis[Symbol.for('phi.contextCap.real')]?.set(`${m.provider}/${m.id}`,220000);
 set(250000,2);
 await h.session.reload();
 await h.session.prompt('turn 2');
 assert.equal(h.session.model.contextWindow,250000,'compaction reads the raised limit');
 assert.equal(h.session.getContextUsage().contextWindow,250000,'footer reads the raised limit');
});

// brook 12-09 "two layers": Auto only picks the model. mlinfra picked Opus by hand after Auto had routed to Opus and got
// "no Claude account ready (Auto: every account it may try is out)" with two accounts at 79% and 84%: the pick reused
// Auto's spent per-request allowance. Now Auto keeps no accounts, so Auto on Opus and a picked Opus get the same accounts.
test('two layers: Auto routed to a model and the same model picked by hand get the same account order', async()=>{
 writeFileSync(join(process.env.PHI_HOME,'config.json'),JSON.stringify({accounts:[{id:'a',label:'a'},{id:'b',label:'b'},{id:'cx',label:'cx',provider:'codex',dir:process.env.PHI_HOME}]}));
 __lc('route-event');
 let vm; const hs={}; register({on:(e,f)=>{(hs[e]??=[]).push(f);},sendMessage(){},registerVirtualModel(d){vm=d;}});
 const ctx={modelRegistry:{find:(p,i)=>({provider:p,id:i,contextWindow:200000})},sessionManager:{getSessionId:()=>'s-two'}};
 const routed=vm.route({thinkingLevel:'off'},ctx).model, key=`${routed.provider}/${routed.id}`;
 const viaAuto=accountOrder(key,'claude','s-two');
 for(const f of hs.model_select) await f({model:routed},ctx);
 assert.deepEqual(accountOrder(key,'claude','s-two'),viaAuto,'a pick changes nothing in the account layer');
 assert.deepEqual(viaAuto,['a','b']);
 // A limit on a is seen by both: the next request of either starts on b.
 reportAnswer(key,'claude','s-two','a',{kind:'limit',scope:'model'});
 assert.deepEqual(accountOrder(key,'claude','s-two'),['b']);
});
