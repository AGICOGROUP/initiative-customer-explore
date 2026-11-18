import {CloudStore,now} from './cloud-store';
import {instructions} from './research-instructions';
import dossierJSON from './dossier-schema.json';
import {csvCell} from './domain';

const json=(value:unknown,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'private, no-store'}});
const obj=(properties:Record<string,unknown>,required:string[]=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false});
const string={type:'string'},anyObject={type:'object',additionalProperties:true};
const lease={runId:string,leaseToken:string};
const tools=[
 {name:'create_research_run',description:'按明确条件创建调查任务并返回run_id；同一requestKey重试不重复创建，不自动启动或领取调查',annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},inputSchema:obj({requestKey:string,input:obj({country:string,type:string,product:string,notes:string,mode:{enum:['discover','refresh']},target:{type:'integer',minimum:1,maximum:30},minutes:{type:'integer',minimum:2,maximum:60}},['country','type','product'])})},
 {name:'get_research_instructions',description:'获取云端客户调查要求与客户档案结构，不领取任务',inputSchema:obj({})},
 {name:'get_job',description:'读取任务、已保存卡片和执行记录',inputSchema:obj({runId:string})},
 {name:'claim_next_run',description:'原子领取排队或租约已过期的任务；没有任务返回null；返回执行租约和画像',inputSchema:obj({runId:string},[])},
 {name:'record_progress',description:'保存实际查询、检查点与调查进度，并将租约续至30分钟',inputSchema:obj({...lease,stage:string,checkpoint:anyObject,queries:{type:'array',items:string}})},
 {name:'read_public_source',description:'读取公开HTTPS原始网页，保存真实文本，用于后续事实及联系方式核对',inputSchema:obj({...lease,url:string})},
 {name:'save_customer',description:'保存已调查客户及事实、推断、缺口；只认已实际读取来源中的事实摘录',inputSchema:obj({...lease,dossier:dossierJSON})},
 {name:'finish_run',description:'结束本轮并保存来源覆盖、缺口及下一步；不完整档案不能冒充全部完成',inputSchema:obj({...lease,status:{enum:['completed','partial','failed']},summary:string,scope:anyObject,progress:anyObject})},
];
async function readSource(store:CloudStore,a:any){await store.assertLease(a.runId,a.leaseToken);let url=new URL(a.url);let text='',title='';
 for(let i=0;i<4;i++){
  if(url.protocol!=='https:'||url.username||url.password||url.port&&url.port!=='443'||/^[\d.]+$/.test(url.hostname)||url.hostname.includes(':')||!url.hostname.includes('.')||/(^|\.)(localhost|local|internal|lan|home|invalid)$/.test(url.hostname))throw Error('仅允许公开HTTPS域名');
  const r=await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(20000),headers:{'User-Agent':'AGICO-Research/0.2'}});
  if(r.status>=300&&r.status<400){url=new URL(r.headers.get('location')||'',url);continue;}
  if(!r.ok)throw Error('读取来源失败 HTTP '+r.status);
  if(!/text\/html|text\/plain/i.test(r.headers.get('content-type')||''))throw Error('当前来源读取器仅支持HTML/文本');
  const reader=r.body!.getReader();let bytes=0;const parts:Uint8Array[]=[];try{while(true){const v=await reader.read();if(v.done)break;bytes+=v.value.byteLength;if(bytes>1_000_000)throw Error('来源超过大小上限');parts.push(v.value);}}finally{await reader.cancel();}
  const html=new TextDecoder().decode(await new Blob(parts as any).arrayBuffer());title=html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]||url.hostname;
  text=html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,' ').replace(/<[^>]+>/g,' ').replace(/&nbsp;|&#160;/gi,' ').replace(/&amp;/gi,'&').replace(/&quot;/gi,'"').replace(/&#39;|&apos;/gi,"'").replace(/\s+/g,' ').trim().slice(0,180000);break;
 }
 if(!text)throw Error('来源无可读文本');const id=crypto.randomUUID();await store.db.prepare('INSERT INTO research_sources(id,run_id,url,title,content,status,fetched_at) VALUES(?,?,?,?,?,?,?)').bind(id,a.runId,a.url,title,text,'read',now()).run();await store.event(a.runId,'source','已读取：'+title,{url:a.url,sourceId:id});return {sourceId:id,url:a.url,finalUrl:url.href,title,text};
}
async function action(store:CloudStore,name:string,a:any){
 switch(name){
 case 'create_research_run':return store.create(a.requestKey,a.input);
 case 'get_research_instructions':return {instructions,dossierSchema:dossierJSON};
 case 'get_job':return store.details(a.runId);
 case 'claim_next_run':return store.claim(a.runId);
 case 'record_progress':await store.progress(a.runId,a.leaseToken,a.stage,a.checkpoint,a.queries);return {saved:true};
 case 'read_public_source':return readSource(store,a);
 case 'save_customer':return store.save(a.runId,a.leaseToken,a.dossier);
 case 'finish_run':return store.finish(a.runId,a.leaseToken,a.status,a.summary,a.scope,a.progress);
 default:throw Error('工具不存在');
 }
}
export async function cloudApi(request:Request,env:{DB?:D1Database}){
 const url=new URL(request.url);if(!env.DB)return json({error:'云端数据库尚未绑定'},503);const store=new CloudStore(env.DB);
 try{
 if(request.method==='OPTIONS')return new Response(null,{status:204});
 if(request.method==='POST'&&url.pathname!=='/mcp'&&request.headers.get('Origin')&&request.headers.get('Origin')!==url.origin)return json({error:'无效来源'},403);
 if(request.method==='POST'&&Number(request.headers.get('Content-Length')||0)>400000)return json({error:'请求超过大小限制'},413);
 if(url.pathname==='/mcp'){
  if(request.method==='GET')return new Response(null,{status:405});
  const rpc:any=await request.json();let result:any;
  try{if(rpc.method==='server/discover')result={supportedVersions:['2026-07-28'],capabilities:{tools:{}}};else if(rpc.method==='initialize')result={protocolVersion:rpc.params?.protocolVersion||'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'AGICO Customer Research',version:'0.2'}};else if(rpc.method==='tools/list')result={tools};else if(rpc.method==='tools/call')result={content:[{type:'text',text:JSON.stringify(await action(store,rpc.params.name,rpc.params.arguments||{}))}]};else if(rpc.method?.startsWith('notifications/'))return new Response(null,{status:202});else throw Error('不支持的MCP方法');return json({jsonrpc:'2.0',id:rpc.id,result});}
  catch(e){return json({jsonrpc:'2.0',id:rpc.id,result:{isError:true,content:[{type:'text',text:String(e)}]}});}
 }
 if(url.pathname==='/api/health')return json({status:'ok',role:'operator',database:'Sites 云端 D1',engine:'ChatGPT 云端任务领取',outreach:false,cloud:true});
 if(url.pathname==='/api/runs'&&request.method==='GET')return json(await store.list());
 if(url.pathname==='/api/runs'&&request.method==='POST'){const v:any=await request.json();return json(await store.create(v.key,v.input),201);}
 if(url.pathname==='/api/customers')return json(await store.cards());
 if(url.pathname==='/api/stats'){const date=url.searchParams.get('date')||new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'});const day=(s:string)=>new Date(s).toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'});const runs=await store.list();const companies=await store.rows('SELECT * FROM research_companies');const versions=await store.rows('SELECT company_id,created_at FROM research_versions');return json({new_companies:companies.filter(c=>day(c.created_at)===date).length,researched:new Set(versions.filter(v=>day(v.created_at)===date).map(v=>v.company_id)).size,tasks:runs.filter(r=>day(r.created_at)===date).length});}
 if(url.pathname==='/api/export'){const q=url.searchParams.get('q')?.toLowerCase(),grade=url.searchParams.get('grade');const cards=(await store.cards(url.searchParams.get('run')||undefined)).filter(c=>(!q||JSON.stringify(c.dossier).toLowerCase().includes(q))&&(!grade||c.dossier.grade===grade));const lines=[['企业','国家','官网','业务','开发价值','等级','联系方式','建议','来源']];for(const {dossier:d} of cards)lines.push([d.name,d.country,d.website,d.business,d.score??'待评估',d.grade,d.contacts.map((c:any)=>c.role+':'+c.channel).join(';'),d.suggestion,d.facts.map((f:any)=>f.sourceUrl).join(';')]);return new Response('\uFEFF'+lines.map(row=>row.map(csvCell).join(',')).join('\r\n'),{headers:{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="customers.csv"','Cache-Control':'no-store'}});}
 const match=url.pathname.match(/^\/api\/runs\/([a-f0-9-]+)(?:\/(cancel|continue))?$/);
 if(match){const run=await store.run(match[1]);if(!run)return json({error:'任务不存在'},404);if(request.method==='GET'&&!match[2])return json(await store.details(run.id));
  if(request.method==='POST'&&match[2]==='cancel'){await store.db.prepare("UPDATE research_runs SET cancel_requested=1,status='cancelled',stage='cancelled',lease_token=NULL,updated_at=? WHERE id=? AND status IN('queued','running')").bind(now(),run.id).run();return json({ok:true});}
  if(request.method==='POST'&&match[2]==='continue'){if(['queued','running'].includes(run.status))return json({error:'任务仍在运行'},409);const v:any=await request.json();return json(await store.create(v.key,{...run.input,notes:run.input.notes+'\n请接续上一任务未查范围，读取已有客户及历史方向；不重复统计客户。上一任务：'+run.id},run.id),201);}}
 if(url.pathname==='/api/cloud-instructions')return json({instructions});
 return json({error:'接口不存在'},404);
 }catch(e){return json({error:String(e).slice(0,1600)},400);}
}
