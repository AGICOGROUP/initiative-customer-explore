import {readFile} from 'node:fs/promises';
import https from 'node:https';
const fetch=(url,init={})=>new Promise((resolve,reject)=>{const req=https.request(url,{method:init.method||'GET',headers:init.headers,signal:AbortSignal.timeout(25000)},res=>{let raw='';res.on('data',x=>raw+=x);res.on('end',()=>resolve({ok:res.statusCode>=200&&res.statusCode<300,status:res.statusCode,text:async()=>raw}));});req.on('error',reject);if(init.body)req.write(init.body);req.end();});
let raw='';process.stdin.setEncoding('utf8');if(process.stdin.isTTY)process.stdin.setRawMode(true);
for await(const part of process.stdin){raw+=part;if(raw.includes('\u0003'))process.exit(130);if(raw.includes('\n')||raw.includes('\r'))break;}
const input=JSON.parse(raw);const origin='https://agico-customer-research.evergreenpelletizer.chatgpt.site';
if(process.stdin.isTTY)process.stdin.setRawMode(false);process.stdin.pause();
if(input.siteUrl!==origin)throw Error('Site origin mismatch');
const headers={'OAI-Sites-Authorization':'Bearer '+input.token,'Content-Type':'application/json'};
let response;
if(input.operation==='health')response=await fetch(origin+'/api/health',{headers});
else if(input.operation==='create-run')response=await fetch(origin+'/api/runs',{method:'POST',headers,body:JSON.stringify(input.arguments)});
else if(input.operation==='job')response=await fetch(origin+'/api/runs/'+encodeURIComponent(input.arguments.runId),{headers});
else if(input.operation==='mcp')response=await fetch(origin+'/mcp',{method:'POST',headers,body:JSON.stringify(input.arguments)});
else throw Error('Unsupported service operation');
if(!response.ok)throw Error('Site HTTP '+response.status+' '+(await response.text()).slice(0,600));
console.log(await response.text());
