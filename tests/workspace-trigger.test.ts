import {test} from 'node:test';
import assert from 'node:assert/strict';
const {triggerWorkspaceAgent,readWorkspaceAgentRun}=await import(new URL('../scripts/workspace-agent-trigger.mjs',import.meta.url).href);
const config={channel:'agtch_test_channel',token:'isolated-test-token'};
const task={runId:'isolation-run-001',idempotencyKey:'isolation-event-001',input:{country:'隔离验证市场'},instructionsVersion:'research-v1'};

test('GPT触发：固定官方地址、独立会话、原条件和稳定幂等键，接受不等于研究完成',async()=>{
 const calls:any[]=[];
 const fetcher=async(url:string,options:any)=>{calls.push({url,options});return Response.json({conversation_url:'https://chatgpt.com/c/test-conversation',agent_trigger_run_id:'apirun_test'},{status:202});};
 const first=await triggerWorkspaceAgent(config,task,fetcher);
 const second=await triggerWorkspaceAgent(config,task,fetcher);
 assert.equal(first.state,'accepted');assert.equal(second.state,'accepted');assert.equal(first.runId,task.runId);
 assert.equal(calls[0].url,'https://api.chatgpt.com/v1/workspace_agents/agtch_test_channel/trigger');
 assert.equal(calls[0].options.redirect,'error');
 assert.equal(calls[0].options.headers['Idempotency-Key'],calls[1].options.headers['Idempotency-Key']);
 const body=JSON.parse(calls[0].options.body);assert.equal(body.conversation_key,task.runId);
 assert.match(body.input,/隔离验证市场/);assert.match(body.input,/isolation-run-001/);
 assert.equal(first.completed,undefined);assert.equal(JSON.stringify(first).includes(config.token),false);
});
test('GPT触发：缺少授权不发请求，访问失败不暴露凭据或响应正文',async()=>{
 let calls=0;const fetcher=async()=>{calls++;return new Response('private upstream body',{status:403});};
 assert.equal((await triggerWorkspaceAgent({...config,token:''},task,fetcher)).state,'unconfigured');assert.equal(calls,0);
 const result=await triggerWorkspaceAgent(config,task,fetcher);assert.equal(result.state,'rejected');assert.equal(result.httpStatus,403);
 assert.equal(JSON.stringify(result).includes('private'),false);
});
test('GPT触发：超时、5xx和不完整回执为未知，不能声称未接收并重新建任务',async()=>{
 for(const fetcher of [async()=>{throw Error('network secret');},async()=>new Response('oops',{status:503}),async()=>Response.json({},{status:202}),async()=>Response.json({conversation_url:'https://evil.example/c/1'},{status:202})]){
  const r=await triggerWorkspaceAgent(config,task,fetcher);assert.equal(r.state,'unknown');assert.equal(r.idempotencyKey,task.idempotencyKey);assert.equal(JSON.stringify(r).includes('secret'),false);
 }
});
test('GPT触发：拒绝不合法入口与任务，无外部请求',async()=>{
 const fetcher=async()=>{throw Error('should not call');};
 await assert.rejects(triggerWorkspaceAgent({...config,channel:'../../other'},task,fetcher));
 await assert.rejects(triggerWorkspaceAgent(config,{...task,idempotencyKey:''},fetcher));
});
test('GPT触发：官方允许会话链接为null，有平台运行回执仍为已接收',async()=>{
 const r=await triggerWorkspaceAgent(config,task,async()=>Response.json({conversation_url:null,agent_trigger_run_id:'apirun_waiting'},{status:202}));
 assert.equal(r.state,'accepted');assert.equal(r.conversationUrl,null);assert.equal(r.platformRunId,'apirun_waiting');
});
test('GPT状态：查询指定平台运行，完成不代表客户数据已交付',async()=>{
 let seen:any;
 const result=await readWorkspaceAgentRun(config,'apirun_test',async(url:string,options:any)=>{
  seen={url,options};return Response.json({id:'apirun_test',status:'completed',conversation_url:'https://chatgpt.com/c/test'});
 });
 assert.equal(seen.url,'https://api.chatgpt.com/v1/workspace_agents/agtch_test_channel/runs/apirun_test');
 assert.equal(seen.options.method,'GET');assert.equal(seen.options.redirect,'error');
 assert.equal(result.state,'observed');assert.equal(result.platformStatus,'completed');assert.equal(result.delivered,undefined);
});
test('GPT状态：不匹配标识、未知状态和权限失败不能推定原运行已结束',async()=>{
 for(const response of [Response.json({id:'apirun_other',status:'completed'}),Response.json({id:'apirun_test',status:'future-status'}),new Response('secret body',{status:403})]){
  const r=await readWorkspaceAgentRun(config,'apirun_test',async()=>response);assert.equal(r.state,'unknown');assert.equal(JSON.stringify(r).includes('secret'),false);
 }
 await assert.rejects(readWorkspaceAgentRun(config,'../wrong',async()=>{throw Error('should not call');}));
});
