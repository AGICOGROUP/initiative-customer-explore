import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { migrate, openDB } from "../src/db";
import { RemoteRuns } from "../src/remote-runs";
import { pruneTaskAudit, readTaskAudit } from "../src/task-audit";
import { resetState, resetWorkbench } from "../src/workbench-reset";

test("research and follow-up audit records survive retries and expire after 15 days without deleting results",async () => {
  const db=await openDB(":memory:");
  const directory=await mkdtemp(join(tmpdir(),"agico-audit-reset-"));
  const input={country:"Morocco",target:25};
  try {
    await migrate(db);
    await migrate(db);
    await new RemoteRuns(db).migrate();
    await db.query("INSERT INTO runs(id,request_key,input) VALUES('main','request',$1)",[JSON.stringify(input)]);
    await db.query("UPDATE runs SET status='running' WHERE id='main'");
    const detail={phase:"official-directory",url:"https://official.example/report?api_key=private-value#page=7",
      credential:"hidden",rawResponse:"not a log item",rawProposals:3};
    await db.query("INSERT INTO events(run_id,kind,message,payload) VALUES('main','source','Bearer do-not-keep',$1)",
      [JSON.stringify(detail)]);
    await db.query("INSERT INTO sources(id,run_id,url,title,excerpt,hash,status) VALUES('src','main','https://official.example/','title','not a log item','hash','read')");
    await db.query("INSERT INTO pro_batch_receipts(run_id,batch,envelope,companies,original_sha256) VALUES('main',1,'{}','[]','fixture')");
    await db.query("INSERT INTO company_followups(id,run_id,company_id,request_id,base_hash,purpose) VALUES('follow','main','company','one','hash','contacts')");
    await db.query("INSERT INTO company_contact_batches(id,run_id,request_id,job_ids) VALUES('batch','main','batch-request','[\"follow\"]')");
    const progress={missing:["keyContact"], evidence:[{text:"unrelated raw page text"}], spentMs:250,
      rounds:[{id:"contact-research",status:"settled",attempted:["https://official.example/"],read:[],searches:2,models:1}]};
    await db.query("UPDATE company_followups SET status='incomplete',contact_progress=$1,changed_fields='[\"官网\"]',audit=$2,finished_at=now()",
      [JSON.stringify(progress),JSON.stringify({sourceFailures:[{reason:"HTTP 403",url:"https://official.example/"}]})]);
    const full=await readTaskAudit(db,"main","0");
    assert.deepEqual(full.entries.map(item=>item.kind),[
      "research.state","research.state","research.step","research.source","research.receipt","contacts.step","contacts.batch","contacts.step",
    ]);
    const serialized=JSON.stringify(full);
    assert.match(serialized,/official-directory|contact-research/u);
    assert.match(serialized,/https:\/\/official\.example\/report#page=7/u);
    assert.match(serialized,/rawProposals/u);
    assert.match(serialized,/HTTP 403/u);
    assert.doesNotMatch(serialized,/do-not-keep|private-value|hidden|not a log item|unrelated raw page/u);
    assert.deepEqual((await readTaskAudit(db,"main",full.entries[1].id)).entries,full.entries.slice(2));
    await db.query("UPDATE runs SET status='completed' WHERE id='main'");
    const closed=await readTaskAudit(db,"main","0");
    const settings={corePath:join(directory,"core"),runnerDir:join(directory,"runner"),
      backupRoot:join(directory,"backups"),lockPort:0};
    await mkdir(settings.runnerDir);
    const core=await openDB(settings.corePath);
    try { await migrate(core); } finally { await core.close(); }
    const cleared=await resetWorkbench(db,settings,(await resetState(db)).revision);
    assert.equal(cleared.tasks,1);
    assert.equal((await resetState(db)).count,0);
    assert.equal((await db.query("SELECT id FROM company_followups")).rows.length,0);
    assert.deepEqual(await readTaskAudit(db,"main","0"),closed);
    const future=new Date(Date.now()+15*24*60*60*1000+1000);
    assert.equal((await readTaskAudit(db,"main","0",future)).entries.length,0);
    assert.equal((await db.query("SELECT 1 FROM task_audit")).rows.length,closed.entries.length);
    await pruneTaskAudit(db,future);
    assert.equal((await db.query("SELECT 1 FROM task_audit")).rows.length,0);
  } finally {
    await db.close();
    await rm(directory,{recursive:true,force:true});
  }
});
