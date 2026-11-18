import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
const {cloudApi}=await import(new URL('../cloud-source/lib/cloud-api.ts',import.meta.url).href);
test('站点工具创建任务：重复提交只有一条、不同条件拒绝、按指定任务领取',async()=>{
 const sql=new DatabaseSync(':memory:');sql.exec(readFileSync('cloud-source/drizzle/0000_little_hitman.sql','utf8'));
 const db:any={prepare(query:string){let args:any[]=[];return {bind(...v:any[]){args=v;return this;},async all(){return {results:sql.prepare(query).all(...args)};},async first(){return sql.prepare(query).get(...args)||null;},async run(){sql.prepare(query).run(...args);return {success:true};}};}};
 const rpc=async(method:string,params:any={})=>(await cloudApi(new Request('https://isolated.example/mcp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})}),{DB:db})).json() as Promise<any>;
 try {
  const listing=await rpc('tools/list');assert.ok(listing.result.tools.some((t:any)=>t.name==='create_research_run'));
  const input={country:'隔离测试市场',type:'预拌混凝土企业',product:'混凝土搅拌站',target:1,minutes:2};
  const create=()=>rpc('tools/call',{name:'create_research_run',arguments:{requestKey:'mcp-isolated-test-001',input}});
  const first=await create(),again=await create();assert.equal(first.result.isError,undefined);
  const run=JSON.parse(first.result.content[0].text);assert.equal(JSON.parse(again.result.content[0].text).id,run.id);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM research_runs').get()!.n,1);
  const bad=await rpc('tools/call',{name:'create_research_run',arguments:{requestKey:'mcp-isolated-test-001',input:{...input,country:'不同市场'}}});assert.equal(bad.result.isError,true);
  const claimed=await rpc('tools/call',{name:'claim_next_run',arguments:{runId:run.id}});assert.equal(JSON.parse(claimed.result.content[0].text).run.id,run.id);
 } finally {sql.close();}
});
