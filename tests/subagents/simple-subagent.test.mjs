// @area job/subagents @speed commit
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateToolArguments } from '@earendil-works/pi-ai';
import { simplifySubagent, subagentRequest } from '../../plugins/subagents/simple-subagent.ts';
/** Tokens of the tool as a provider sends it, at 3.7 characters each. */
const toolTokens = t => Math.round(JSON.stringify({ name: t.name, description: t.description ?? '', input_schema: t.parameters ?? {} }).length / 3.7);
import { tempKnobsHome } from '../helpers/knobs-file.mjs';
tempKnobsHome(); // defaults, never brook's real knobs.json

const tool = simplifySubagent({ name:'subagent', label:'Subagent', description:'old', parameters:{}, execute: async()=>({content:[]}) });
const validate = args => validateToolArguments(tool,{type:'toolCall',id:'t',name:'subagent',arguments:args});
test('full subagent definition fits the 2000 estimated token budget',()=>{
 assert.ok(toolTokens(tool) <= 2000);
 console.log('Compact subagent estimated tokens:',toolTokens(tool));
});
test('delegation guidance lives in the guideline once, and the description keeps only what the schema cannot say',()=>{
 assert.deepEqual(tool.promptGuidelines, ['Use subagents when delegation or parallel work would help.']);
 assert.doesNotMatch(tool.description, /Keep the critical path|Sequence with todo|keep working meanwhile/, 'no duplicated workflow prescriptions');
 assert.equal(tool.promptSnippet, 'Delegate tasks to other agents');
 // brook 11-09: the briefing rules live here too, so the cap grew from 650.
 // brook 11-18: plus the cheap-check briefing and the direction/approach/progress check line.
 // brook 11-18: length is a warning, not a cap.
 if (tool.description.length > 1300) console.warn(`warning: subagent description is ${tool.description.length} chars (soft limit 1300)`);
 assert.match(tool.description, /NOT merged/);
 assert.match(tool.description, /how to check it cheaply/);
 assert.match(tool.description, /direction, approach \(efficiency\) and progress/);
 assert.match(tool.description, /never overlap writers/);
 assert.match(tool.description, /shared cwd/);
 assert.match(tool.description, /your system prompt, tools, permissions/);
 assert.match(tool.description, /do not undo work already done/);
 assert.match(tool.description, /delegation does not grant permission/);
 assert.doesNotMatch(tool.description, /configuration|configured model|resolved at launch/, 'no internals the model cannot act on');
});
test('only worker and scout can be delegated, in both schema and executor',()=>{
 for(const agent of ['worker', 'scout']) {
  const args={action:'start',tasks:[{agent,task:'Assigned task'}]};
  assert.doesNotThrow(()=>validate(args));
  assert.doesNotThrow(()=>subagentRequest(args));
 }
 for(const agent of ['reviewer', 'researcher', 'oracle', 'custom', 'developer']) {
  const args={action:'start',tasks:[{agent,task:'Assigned task'}]};
  assert.throws(()=>validate(args));
  assert.throws(()=>subagentRequest(args), /Available subagent roles: worker and scout/);
 }
});
test('the main agent sees one line per role and no other agent names',()=>{
 assert.match(tool.description, /scout: read-only, answers a question with file:line/);
 assert.match(tool.description, /worker: edits the files it owns/);
 assert.doesNotMatch(JSON.stringify(tool.parameters), /reviewer|researcher|configured agent/);
});
test('single task uses the upstream async child interface without overriding policy',()=>{
 const args=validate({action:'start',tasks:[{agent:'worker',task:'Fix tests'}]});
 assert.deepEqual(subagentRequest(args),{agent:'worker',task:'Fix tests',async:true,context:'fresh'});
 assert.equal(subagentRequest({action:'start',tasks:[{agent:'worker',task:'Fix tests'}],context:'fork'}).context,'fork');
});
test('parallel tasks share cwd by default and can request isolation; task strings are not executable',async()=>{
 const tasks=[{agent:'worker',task:'quote " ` ${evil()} ;'},{agent:'scout',task:'Find entry points'}];
 const request=subagentRequest(validate({action:'start',tasks}));
 assert.equal(request.async,true); assert.equal(request.worktree,undefined);
 assert.equal(request.context,'fresh');
 assert.equal(subagentRequest({action:'start',tasks,context:'fork'}).context,'fork');
 assert.equal(subagentRequest({action:'start',tasks,worktree:true}).worktree,true);
 assert.equal(subagentRequest({action:'start',tasks,worktree:false}).worktree,false);
 let received;
 const result=await new Function('runs',`return (async()=>{${request.options.script}})()` )({all:async children=>{received=children;return ['a','b'];}});
 assert.deepEqual(received,tasks.map((t,i)=>({key:`task-${i+1}`,...t})));
 assert.deepEqual(result,['a','b']);
});
test('status, guidance and stop translate to existing upstream management actions',()=>{
 assert.deepEqual(subagentRequest({action:'status'}),{action:'status',view:'fleet'});
 assert.deepEqual(subagentRequest({action:'status',id:'r',index:1}),{action:'status',id:'r',view:'transcript',index:1});
 assert.deepEqual(subagentRequest({action:'steer',id:'r',message:'Review only',index:0}),{action:'steer',id:'r',message:'Review only',index:0});
 assert.deepEqual(subagentRequest({action:'stop',id:'r'}),{action:'interrupt',id:'r'});
});
test('advanced controls and inconsistent arguments fail closed',()=>{
 for(const args of [{action:'start',tasks:[]},{action:'stop'},{action:'steer',id:'r'},{action:'status',tasks:[]},{action:'stop',id:'r',index:0},{action:'status',index:0},{action:'start',tasks:[{agent:'worker',task:'x',model:'override'}]},{action:'start',workflowScript:'evil()'},{action:'start',tasks:[{agent:'scout',task:'x'}],worktree:'yes'},{action:'start',tasks:[{agent:'scout',task:'x'}],context:'profile'},{action:'status',worktree:true},{action:'status',context:'fork'},{action:'schedule.create'}]) assert.throws(()=>subagentRequest(args));
 assert.throws(()=>validate({action:'schedule.create'}));
});
test('executor preserves context, abort signal, updates, results and errors',async()=>{
 const signal=new AbortController().signal, ctx={},update=()=>{};
 const result={content:[{type:'text',text:'receipt'}],details:{asyncId:'r'}};
 const wrapped=simplifySubagent({...tool,execute:async(...args)=>{
 assert.deepEqual(args,['t',{action:'interrupt',id:'r'},signal,update,ctx]);return result;
 }});
 assert.equal(await wrapped.execute('t',{action:'stop',id:'r'},signal,update,ctx),result);
 const error=new Error('permission denied');
 const failing=simplifySubagent({...tool,execute:async()=>{throw error;}});
 await assert.rejects(()=>failing.execute('t',{action:'stop',id:'r'},signal,update,ctx), e=>e===error);
});

test('translated requests validate against the installed upstream public schema',async()=>{
 const {createJiti}=await import('jiti');
 const {SubagentParams}=await createJiti(import.meta.url).import('../../node_modules/pi-subagents/src/extension/schemas.js');
 const backend={...tool,parameters:SubagentParams};
 for(const input of [
 {action:'start',tasks:[{agent:'worker',task:'Fix tests'}]},
 {action:'start',tasks:[{agent:'scout',task:'Inspect'}],worktree:true,context:'fork'},
 {action:'start',tasks:[{agent:'scout',task:'Inspect A'},{agent:'worker',task:'Inspect B'}],worktree:true},
 {action:'start',tasks:[{agent:'scout',task:'Inspect A'},{agent:'worker',task:'Inspect B'}]},
 {action:'status'},{action:'status',id:'r',index:0},
 {action:'steer',id:'r',message:'Read only',index:0},{action:'stop',id:'r'}]) {
 const arguments_=subagentRequest(input);
 assert.doesNotThrow(()=>validateToolArguments(backend,{type:'toolCall',id:'t',name:'subagent',arguments:arguments_}));
 }
});
