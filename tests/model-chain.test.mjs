// @area models @speed fast
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
process.env.PIX_HOME=mkdtempSync(join(tmpdir(),'pix-chain-isolated-'));
// brook 11-09: one Claude account here, so a quota error on it moves the global route to the next model.
writeFileSync(join(process.env.PIX_HOME,'accounts.json'),JSON.stringify({accounts:[{id:'own',label:'own'}]}));
import test from 'node:test';
import assert from 'node:assert/strict';
import register, { config, limited, DEFAULT_CHAIN, capContext } from '../plugins/model-chain/index.ts';
import { goalSession, call, say } from './helpers/goal-session.mjs';

test('caps late-created physical models and the Auto facade',()=>{
 for(const id of DEFAULT_CHAIN) assert.equal(capContext({id,contextWindow:1000000}).contextWindow,200000);
 assert.equal(capContext({contextWindow:128000}).contextWindow,128000);
});

test('chain order is fixed, official DeepSeek only, OpenRouter rejected', () => {
 assert.deepEqual(DEFAULT_CHAIN, ['pix-anthropic/claude-fable-5-2','pix-anthropic/claude-opus-5-5','pix-codex/gpt-6.1-sol','deepseek-official/deepseek-v4-pro']);
 assert.deepEqual(config(DEFAULT_CHAIN).chain, DEFAULT_CHAIN);
 assert.throws(()=>config(['anthropic/a','openai-codex/b','openrouter/c']));
 assert.throws(()=>config(['openai-codex/b','anthropic/a','deepseek-official/c']));
 assert.ok(limited('pix-anthropic: no Claude account ready (see claude-route)')); assert.ok(limited('429')); assert.ok(limited('account left=0')); assert.ok(!limited('connection reset'));
});

test('one failed entry makes exactly one hop; user and tool results are not edited or resent', async () => {
 const handlers={}, sends=[], models=DEFAULT_CHAIN.map(k=>{const [provider,id]=k.split('/');return {provider,id};});
 let model=models[0], switches=[];
 register({on:(n,f)=>handlers[n]=f,sendMessage:m=>sends.push(m),setModel:async m=>{model=m;switches.push(m);return true;}});
 const ctx={get model(){return model;},modelRegistry:{find:(p,id)=>models.find(m=>m.provider===p&&m.id===id)}};
 await handlers.before_agent_start({},ctx);
 handlers.turn_end({message:{role:'assistant',stopReason:'error',errorMessage:'429 secret-token'},messageEntryId:'failed'},ctx);
 const r=await handlers.agent_before_settle({outcome:'error'},ctx);
 assert.equal(switches.length,1); assert.equal(model,models[1]);
 assert.deepEqual(r.entries[0],{type:'context_edit',targetId:'failed',replacement:null});
 assert.equal(r.continue,true); assert.equal(r.entries[2].customType,'pix-model-chain');
 assert.equal(await handlers.agent_before_settle({outcome:'error'},ctx),undefined);
 assert.equal(sends.length,0); assert.ok(!JSON.stringify(r).includes('secret-token'));
 handlers.turn_end({message:{role:'assistant',stopReason:'error',errorMessage:'429'},messageEntryId:'failed2'},ctx);
 assert.equal((await handlers.agent_before_settle({outcome:'error'},ctx)).continue,true);
 assert.equal(model,models[2]);
 handlers.turn_end({message:{role:'assistant',stopReason:'error',errorMessage:'429'},messageEntryId:'failed3'},ctx);
 assert.equal((await handlers.agent_before_settle({outcome:'error'},ctx)).continue,true);
 assert.equal(model,models[3]);
 handlers.turn_end({message:{role:'assistant',stopReason:'error',errorMessage:'429'},messageEntryId:'failed4'},ctx);
 assert.equal(await handlers.agent_before_settle({outcome:'error'},ctx),undefined);
 assert.equal(switches.length,3);
 await handlers.before_agent_start({},ctx);
 assert.equal(model,models[3], 'fallback stays selected');
 const realNow=Date.now; Date.now=()=>realNow()+16*60_000;
 try { await handlers.before_agent_start({},ctx); assert.equal(model,models[3], 'elapsed time never probes higher provider'); }
 finally { Date.now=realNow; }
});

test('real runtime retries existing user and completed tool result, no double tool execution', {timeout:20000}, async t=>{
 // Use three real catalog models under the required provider families, registering aliases with test-only credentials.
 const chain=['anthropic/claude-opus-4-6','openai-codex/gpt-5.3-codex','deepseek-official/test'];
 const chainFile=join(process.env.PIX_HOME,'model-chain.json'); writeFileSync(chainFile,JSON.stringify({chain})); t.after(()=>rmSync(chainFile,{force:true}));
 let calls=0;
 // Fresh quota state: the previous test cooled the only Claude account.
 writeFileSync(join(process.env.PIX_HOME,'accounts-usage.json'),'{}');
 const setup=pi=>{
  pi.registerProvider('openai-codex',{api:'openai-completions',baseUrl:'https://example.invalid',apiKey:'test',models:[{id:'gpt-5.3-codex',name:'codex test',reasoning:false,input:['text'],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:500000,maxTokens:1000}]});
  pi.registerProvider('deepseek-official',{api:'openai-completions',baseUrl:'https://example.invalid',apiKey:'test',models:[{id:'test',name:'test',reasoning:false,input:['text'],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:1000000,maxTokens:1000}]});
  register(pi);
 };
 const h=await goalSession(t,({index})=>{
  calls++;
  if(index===0)return call('bash',{command:'printf saved-tool-result'});
  if(index===1 || index===2)throw new Error('429 rate limit');
  return say('done');
 },{extensions:[setup]});
 // The helper chooses the first Anthropic catalog model; adapt the configured first entry to it.
 const first=h.session.modelRuntime.getModels('anthropic')[0];
 writeFileSync(chainFile,JSON.stringify({chain:[`${first.provider}/${first.id}`,chain[1],chain[2]]}));
 await h.session.reload();
 // A new Pi session starts on Auto (first in enabledModels); the helper starts on a physical model, so pick Auto here.
 await h.session.setModel(h.session.modelRuntime.getModel('pix-auto','auto'));
 await h.session.modelRuntime?.setRuntimeApiKey?.('openai-codex','test');
 await h.session.prompt('preserve-this-user-message');
 await h.until(()=>h.requests.length===4);
 await h.session.agent.waitForIdle();
 assert.equal(h.requests.length,4, 'tool call, Anthropic failure, Codex failure, DeepSeek success');
 assert.equal(h.session.model.contextWindow,200000,'Auto compaction limit');
 assert.equal(h.session.model.provider,'pix-auto');
 assert.equal(h.session.model.id,'auto','selection remains Auto through physical failovers');
 assert.ok(h.session.modelRuntime.getModel('deepseek-official','test'),'physical registry preserved');
 assert.equal(h.requests.filter(r=>r.messages.some(m=>m.role==='toolResult'&&JSON.stringify(m).includes('saved-tool-result'))).length>=1,true);
 for(const r of h.requests) assert.equal(r.messages.filter(m=>m.role==='user'&&JSON.stringify(m).includes('preserve-this-user-message')).length,1);
 for(const r of h.requests.slice(2)) assert.equal(r.messages.filter(m=>m.role==='toolResult'&&JSON.stringify(m).includes('saved-tool-result')).length,1);
 assert.equal(h.sm.getBranch().filter(e=>e.type==='message'&&e.message.role==='toolResult').length,1, 'tool executes only once');
 assert.deepEqual(h.extensionErrors,[]);
 const notices=h.sm.getBranch().filter(e=>e.type==='custom_message'&&e.customType==='pix-model-chain');
 assert.equal(notices.length,2, 'one visible notice per provider hop');
 for(let i=0;i<5;i++) await h.session.prompt(`sticky turn ${i}`);
 await h.session.reload();
 for(let i=0;i<5;i++) await h.session.prompt(`after reload ${i}`);
 assert.equal(`${h.session.model.provider}/${h.session.model.id}`,'pix-auto/auto','reload keeps Auto');
 const route=h.sm.getBranch().filter(e=>e.type==='custom'&&e.customType==='pix-model-route').at(-1).data;
 assert.equal(route.effective,'deepseek-official/test');
 // The footer reads getContextUsage(); routed physical models are fresh objects per lookup and declared 1M/500K here.
 assert.equal(h.session.getContextUsage().contextWindow,200000,'footer/compaction window after failover and reload');
 for(const [p,i] of [['openai-codex','gpt-5.3-codex'],['deepseek-official','test'],[first.provider,first.id]]){
  assert.equal(h.session.modelRuntime.getPhysicalModel(p,i).contextWindow,200000,`${p}/${i} capped`);
 }
 for(const m of h.session.modelRuntime.getModels()) assert.ok(m.contextWindow<=200000,`${m.provider}/${m.id} over 200K`);
 // brook 11-12 "dont lock, i can select other model": a physical pick (/model, Mac Ctrl+P) stays through a turn and a reload.
 await h.session.setModel(h.session.modelRuntime.getModel('openai-codex','gpt-5.3-codex'));
 await h.session.prompt('on the picked model');
 await h.session.reload();
 assert.equal(`${h.session.model.provider}/${h.session.model.id}`,'openai-codex/gpt-5.3-codex','a physical pick stays selected');
 assert.equal(h.session.model.contextWindow,200000,'a picked model is capped too');
 assert.equal(route.route.provider,'deepseek-official','global route.json moved down twice');
 assert.equal(h.sm.getBranch().filter(e=>e.type==='custom_message'&&e.customType==='pix-model-chain').length,2,'later turns/reload never switch back');
});

test('session start and model picks never change the model, in brook\'s sessions and helper children (brook 11-12 "dont lock, i can select other model"; 11-10: helpers keep their launch model)', async () => {
 const auto={provider:'pix-auto',id:'auto'}, opus={provider:'pix-anthropic',id:'claude-opus-5-5'};
 const saved=process.env.PI_SUBAGENT_CHILD;
 try {
  for(const child of [undefined,'1']){
   if(child===undefined) delete process.env.PI_SUBAGENT_CHILD; else process.env.PI_SUBAGENT_CHILD=child;
   const handlers={}, set=[];
   register({on:(n,f)=>handlers[n]=f,sendMessage(){},setModel:async m=>{set.push(m);return true;}});
   const ctx={model:opus,modelRegistry:{find:p=>p==='pix-auto'?auto:undefined},ui:{}};
   for(const reason of ['startup','resume','reload']) await handlers.session_start({reason},ctx);
   await handlers.model_select?.({model:opus},ctx);
   assert.deepEqual(set,[],`PI_SUBAGENT_CHILD=${child}`);
  }
 } finally { if(saved===undefined) delete process.env.PI_SUBAGENT_CHILD; else process.env.PI_SUBAGENT_CHILD=saved; }
});
