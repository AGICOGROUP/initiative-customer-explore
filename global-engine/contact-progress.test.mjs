import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { chromium } from "playwright";
import { openWorkspace } from "./storage.ts";

const out = resolve(process.argv[2] || "outputs/contact-batch-progress");
mkdirSync(out, { recursive: true });
const isolated = mkdtempSync(join(out, "isolated-"));
cpSync(import.meta.dirname, join(isolated, "engine"), { recursive: true });
const engine = join(isolated, "engine");
const database = join(isolated, "test.sqlite");
const store = openWorkspace(database);
const { db } = store;
let server, browser;

// Only the executor is simulated. The actual HTTP and browser paths use the copied application.
writeFileSync(join(engine, "worker.ts"), `
import { openWorkspace } from "./storage";
const [file,id,token] = process.argv.slice(2);
const store = openWorkspace(file);
setInterval(() => { if (store.job(id)?.token !== token) process.exit(0); }, 40);
process.once("disconnect", () => process.exit(0));
`);
cpSync(join(engine,"worker.ts"),join(engine,"native-worker.ts"));
const socket = createServer().listen(0, "127.0.0.1");
await once(socket, "listening");
const port = socket.address().port;
await new Promise(ok => socket.close(ok));
const base = "http://127.0.0.1:" + port;
const endpoint = run => "/api/runs/" + run;
const api = async (path, input) => {
  const response = await fetch(base + path, input === undefined ? {} : {
    method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(input),
  });
  assert.ok(response.ok, response.status);
  return response.json();
};
async function until(fn) {
  const end = Date.now() + 18000;
  while (Date.now() < end) {
    try { if (await fn()) return; } catch {}
    await pause(75);
  }
  assert.fail("Timed out waiting for controlled test state");
}
async function start() {
  server = spawn(process.execPath, ["--import", "tsx", join(engine,"server.ts")], {
    windowsHide:true, stdio:"ignore", env:{...process.env,GLOBAL_WORKBENCH_DB:database,
      GLOBAL_WORKBENCH_PORT:String(port),AGICO_LAN_HOST:""},
  });
  await until(async () => (await api("/api/health")).status === "ok");
}
async function stop() {
  if (server?.exitCode === null) {
    const exited = once(server, "exit");
    server.kill();
    await exited;
  }
}
const card = (id, complete = false) => ({
  id, name:"隔离企业 " + id, country:"巴西", countryCode:"BR", industry:"水泥",
  address:"", sites:[], website:complete ? "https://company.example/" : "",
  emails:complete ? ["info@company.example"] : [], phones:[], contacts:complete ?
    [{name:"Alex Reis",title:"采购",phone:"",email:"alex.reis@company.example",source:""}] : [],
  developments:[], sources:[], notes:[], completeness:0,
});
const seed = (ids, complete = []) => store.tx(() => {
  const run = store.insert("discover","巴西","水泥",ids.length,1);
  ids.forEach(id=>store.save(run,card(id,complete.includes(id))));
  store.finish(run,"done","隔离主任务完成");
  return run;
});
const check = (batch, expected) => {
  assert.deepEqual(expected,Object.fromEntries(Object.keys(expected).map(k=>[k,batch[k]])));
};
const artifacts = name => join(out,name + ".png");

try {
  const mixed = seed(["A","B","C","D","E","F"],["E"]);
  const zero = seed(["G"]);
  const covered = seed(["H"],["H"]);
  const allQueued = seed(["L"]);
  const history = seed(["I","J"]);
  const old = store.insert("contacts","巴西","水泥",2,1,history);
  store.log(old,"启动",{phase:"contacts"});
  db.prepare("INSERT INTO items(job,id,done) VALUES(?, 'I',1),(?, 'J',1)").run(old,old);
  store.log(old,"逐企回收",{id:"I",changedFields:["website","emails"]});
  store.log(old,"逐企回收",{id:"J",changedFields:[]});
  store.finish(old,"done","历史测试");
  const incompleteHistory = seed(["K"]);
  const unproved = store.insert("contacts","巴西","水泥",1,1,incompleteHistory);
  db.prepare("INSERT INTO items(job,id,done) VALUES(?,'K',1)").run(unproved);
  store.finish(unproved,"done","历史凭证不足");
  const blocker = store.insert("discover","巴西","其他",1,1);
  await start();
  const executablePath = ["C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
  browser = await chromium.launch({ headless:true, executablePath });
  const page = await browser.newPage({viewport:{width:420,height:850},reducedMotion:"reduce"});
  const errors = [];
  page.on("pageerror",e=>errors.push(e.message));
  const goto = async (id) => {
    await page.goto(base + "/?run=" + id + "#results");
    await page.locator("#delivery main div.md\\:hidden button").first().waitFor({state:"visible"});
  };
  const status = () => page.locator("#delivery main").innerText();
  const time = () => status();
  const terminal = async pattern => {
    await until(async()=>pattern.test(await status()));
    assert.equal(await page.locator("[data-slot=progress]").isVisible(), false);
    assert.equal(await page.getByRole("progressbar").count(), 0);
    return (await status()).match(/总用时 \d+ 秒/)?.[0] || "";
  };
  const clickBatch = async () => {
    const acknowledgement = page.waitForResponse(r=>r.request().method()==="POST" && r.url().endsWith("/contacts"));
    await page.locator("#delivery").getByRole("button",{name:"补齐联系人",exact:true}).click();
    return (await acknowledgement).json();
  };

  const earlySingle = await api(endpoint(mixed)+"/contacts",{companyId:"F"});
  await goto(mixed);
  const submitted = await clickBatch();
  const id = submitted.id;
  assert.notEqual(id,earlySingle.id);
  check(submitted.batch,{id,scope:"batch",status:"queued",total:4,processed:0,remaining:4,skipped:2});
  await until(async()=>/排队中.*0\/4/.test(await status()));
  assert.doesNotMatch(await time(),/预计还需/);
  await page.screenshot({path:artifacts("queued")});
  const repeat = await api(endpoint(mixed)+"/contacts",{});
  check(repeat,{id,added:0,reason:"batch-active"});
  const occupied = await api(endpoint(mixed)+"/contacts",{companyId:"A"});
  check(occupied,{added:0,reason:"already-queued"});
  assert.equal(db.prepare("SELECT count(*) n FROM jobs WHERE run=? AND kind='contacts'").get(mixed).n,2);

  store.finish(blocker,"done","隔离控制");
  await until(()=>store.job(earlySingle.id).status==="running");
  store.tx(()=>{
    store.settleItem(earlySingle.id,"F","unchanged");
    store.finish(earlySingle.id,"done","隔离控制");
  });
  await until(()=>store.job(id).status==="running");
  await until(async()=>/估算中/.test(await time()));
  store.tx(()=>{
    db.prepare("UPDATE job_progress SET started=? WHERE job=?").run(Date.now()-180000,id);
    assert.equal(store.settleItem(id,"A","changed"),true);
    store.save(mixed,{...card("A"),website:"https://company.example/",emails:["sales@company.example"]});
    assert.equal(store.settleItem(id,"A","changed"),false);
    store.settleItem(id,"B","unchanged");
    store.settleItem(id,"C","error");
  });
  check((await api(endpoint(mixed))).contactBatch,{id,total:4,processed:3,changed:1,unchanged:1,errors:1,remaining:1});
  await until(async()=>/正在补齐联系人.*3\/4.*75%/.test(await status()));
  assert.match(await time(),/已用 3 分.*预计还需约/);
  assert.match(await status(),/已完成/);
  assert.ok((await api(endpoint(mixed))).cards.some(c=>c.emails.includes("sales@company.example")));
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),420);
  await page.screenshot({path:artifacts("running")});
  await page.route("**/api/runs",route=>route.abort());
  await until(()=>page.locator("#connection").isVisible());
  assert.match(await status(),/3\/4/);
  await page.screenshot({path:artifacts("paused")});
  await page.unroute("**/api/runs");
  await until(async()=>!(await page.locator("#connection").isVisible()));
  await stop();
  await start();
  await page.reload();
  await until(async()=>/3\/4/.test(await status()));
  check((await api(endpoint(mixed))).contactBatch,{id,total:4,processed:3,remaining:1});
  store.tx(()=>{store.finish(id,"partial","已到时间上限，已保存已有结果");});
  const endTime = await terminal(/已到时间上限.*剩余 1 家/);
  assert.match(endTime,/总用时/);
  await page.screenshot({path:artifacts("time-limit")});

  for (let i=0;i<10;i++) {
    const single = await api(endpoint(mixed)+"/contacts",{companyId:"B"});
    if (single.added) store.finish(single.id,"cancelled","隔离控制");
  }
  const detail = await api(endpoint(mixed));
  assert.ok(!detail.follow.some(job=>job.id === id));
  assert.equal(detail.contactBatch.id,id);
  await page.reload();
  assert.equal(await terminal(/已到时间上限.*剩余 1 家/),endTime);

  await goto(zero);
  const only = await clickBatch();
  check(only.batch,{scope:"batch",total:1});
  const oneFollow = (await api(endpoint(zero))).follow.find(job=>job.id===only.id);
  assert.equal(oneFollow.progress.scope,"batch");
  assert.equal(oneFollow.companyId,undefined);
  await until(()=>store.job(only.id).status==="running");
  store.tx(()=>{
    store.settleItem(only.id,"G","unchanged");
    store.finish(only.id,"done","隔离零新增");
  });
  const doneDetails = await terminal(/本批补齐已完成.*更新 0 家.*无新增 1 家/);
  assert.match(await status(),/已处理 1\/1 家/);
  await page.screenshot({path:artifacts("done-zero")});
  const again = await clickBatch();
  assert.notEqual(again.id,only.id);
  await api(endpoint(again.id)+"/cancel",{});
  await terminal(/本批补齐已取消.*剩余 1 家/);
  const failed = await clickBatch();
  await until(()=>store.job(failed.id).status==="running");
  store.finish(failed.id,"failed","隔离失败");
  await terminal(/本批补齐失败.*剩余 1 家/);
  const partial = await clickBatch();
  await until(()=>store.job(partial.id).status==="running");
  store.finish(partial.id,"partial","隔离部分完成");
  await terminal(/本批补齐部分完成.*剩余 1 家/);

  await page.locator("#history").selectOption(covered);
  await until(async()=>(await page.locator("#delivery main div.md\\:hidden button").first().textContent())?.includes("隔离企业 H"));
  assert.ok(!(await page.locator("[data-slot=progress]").isVisible()));
  assert.ok(await page.locator("#delivery").getByRole("button",{name:"补齐联系人",exact:true}).isDisabled());
  const skipped = await api(endpoint(covered)+"/contacts",{});
  check(skipped,{added:0,complete:1,reason:"no-need"});

  assert.ok(!(await page.locator("[data-slot=progress]").isVisible()));
  assert.equal((await api(endpoint(covered))).contactBatch,null);
  assert.equal(db.prepare("SELECT count(*) n FROM jobs WHERE run=? AND kind='contacts'").get(covered).n,0);
  await api(endpoint(allQueued)+"/contacts",{companyId:"L"});
  await page.locator("#history").selectOption(allQueued);
  await until(async()=>(await page.locator("#delivery main div.md\\:hidden button").first().textContent())?.includes("隔离企业 L"));
  const alreadyQueued = await clickBatch();
  check(alreadyQueued,{added:0,alreadyQueued:1,reason:"already-queued"});
  await until(async()=>/已在队列/.test(await status()));
  assert.ok(!(await page.locator("[data-slot=progress]").isVisible()));
  assert.equal(db.prepare("SELECT count(*) n FROM jobs WHERE run=? AND kind='contacts'").get(allQueued).n,1);
  const legacy = (await api(endpoint(history))).contactBatch;
  check(legacy,{scope:null,total:2,processed:2,changed:1,unchanged:1});
  assert.ok(legacy.startedAt && legacy.finishedAt >= legacy.startedAt);
  check((await api(endpoint(incompleteHistory))).contactBatch,{scope:null,total:1,processed:1,changed:null,unchanged:null});
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({passed:true,mixed:id,zero:only.id,database,artifacts:out},null,2));
} finally {
  await browser?.close();
  await stop();
  store.db.close();
}
