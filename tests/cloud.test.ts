import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
const {CloudStore}=await import(new URL('../cloud-source/lib/cloud-store.ts',import.meta.url).href);

test('云端队列：持久提交去重、原子领取、租约续期和取消后禁止写入',async()=>{
 const sqlite=new DatabaseSync(':memory:');sqlite.exec(readFileSync('cloud-source/drizzle/0000_little_hitman.sql','utf8'));
 const db:any={prepare(sql:string){let values:any[]=[];return {bind(...args:any[]){values=args;return this;},async all(){return {results:sqlite.prepare(sql).all(...values)};},async first(){return sqlite.prepare(sql).get(...values)||null;},async run(){sqlite.prepare(sql).run(...values);return {success:true};}};},async batch(statements:any[]){sqlite.exec('BEGIN');try{const out=[];for(const s of statements)out.push(await s.run());sqlite.exec('COMMIT');return out;}catch(e){sqlite.exec('ROLLBACK');throw e;}}};
 try{const store=new CloudStore(db),input={country:'验证市场',type:'商混生产企业',product:'搅拌站成套设备',target:1,minutes:2};
 const run=await store.create('cloud-test-idempotency',input),again=await store.create('cloud-test-idempotency',input);assert.equal(run.id,again.id);
 const claim=await store.claim();assert.equal(claim.run.id,run.id);assert.equal((await store.claim()).run,null);
 await store.progress(run.id,claim.leaseToken,'已读取原始来源',{candidate:'明确标识的隔离测试候选'},['测试查询']);
 assert.equal((await store.run(run.id)).checkpoint.candidate,'明确标识的隔离测试候选');
 sqlite.prepare("UPDATE research_runs SET cancel_requested=1,status='cancelled',lease_token=NULL WHERE id=?").run(run.id);
 await assert.rejects(store.progress(run.id,claim.leaseToken,'不应写入',{},[]),/取消/);
 assert.equal((await store.list()).length,1);
 }finally{sqlite.close();}
});
