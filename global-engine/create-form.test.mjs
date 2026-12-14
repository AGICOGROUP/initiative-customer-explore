import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import countries from "./data/countries.json" with {type:"json"};
import { resolveCountry } from "./lib/gazetteer.ts";
import { resolveIndustry } from "./upstream/data/industries.ts";
import { deadlineReached, openWorkspace } from "./storage.ts";

const out = resolve(process.argv[2] || "outputs/global-create-20261211");
const live = process.argv[3];
mkdirSync(out,{recursive:true});
const exe = ["C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
const browser = await chromium.launch({headless:true,executablePath:exe});
let store, server, base = live;
const until = async predicate => {
  for (let i=0;i<200;i++) {
    if (await predicate()) return;
    await delay(75);
  }
  assert.fail("Timed out waiting for application state");
};
const api = async (path, body) => {
  const response = await fetch(base+path, body === undefined ? {} :
    {method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
  assert.ok(response.ok, path + " " + response.status);
  return response.json();
};
async function stop() {
  if (server?.exitCode === null) {
    const exit = once(server,"exit");
    server.kill();
    await exit;
  }
}

try {
  let start, expired;
  if (!live) {
    const root = mkdtempSync(join(out,"isolated-"));
    const engine = join(root,"engine"), database = join(root,"test.sqlite");
    cpSync(import.meta.dirname,engine,{recursive:true});
    const mock = `process.once("disconnect",()=>process.exit(0)); setInterval(()=>{},500);`;
    for (const file of ["worker.ts","native-worker.ts"]) writeFileSync(join(engine,file),mock);
    store=openWorkspace(database);
    const socket=createServer().listen(0,"127.0.0.1");
    await once(socket,"listening");
    const port=socket.address().port;
    await new Promise(ok=>socket.close(ok));
    base="http://127.0.0.1:"+port;
    start=async()=>{
      server=spawn(process.execPath,["--import","tsx",join(engine,"server.ts")],{
        windowsHide:true,stdio:"ignore",env:{...process.env,GLOBAL_WORKBENCH_PORT:String(port),GLOBAL_WORKBENCH_DB:database,AGICO_LAN_HOST:""},
      });
      await until(()=>fetch(base+"/api/health").then(r=>r.ok).catch(()=>false));
    };
    expired=store.insert("discover","巴西","水泥厂",10,2);
    store.db.prepare("UPDATE jobs SET deadline=? WHERE id=?").run(Date.now()-1,expired);
    await start();
    await until(()=>store.job(expired)?.status==="partial");
  }
  const health=await api("/api/health");
  assert.equal(health.createFormVersion,1);
  assert(countries.every(c=>resolveCountry(c.zh)?.iso2===c.iso2));
  const page=await browser.newPage({viewport:{width:1360,height:900}});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.goto(base+"/#create");
  const country=page.locator("#native-create #country"), industry=page.locator("#native-create #industry");
  const openCountry=page.getByRole("button",{name:"选择国家 / 地区",exact:true});
  const openIndustry=page.getByRole("button",{name:"选择企业领域",exact:true});
  await openCountry.click();
  const popup=page.getByRole("dialog");
  await popup.getByRole("button",{name:"非洲",exact:true}).click();
  await popup.getByRole("button",{name:"摩洛哥",exact:true}).click();
  assert.equal(await country.inputValue(),"摩洛哥");
  await openCountry.click();
  await popup.getByRole("button",{name:"南美洲",exact:true}).click();
  assert.equal(await popup.getByRole("button",{name:"摩洛哥",exact:true}).count(),0);
  await page.screenshot({path:join(out,live?"live-country.png":"desktop-country.png")});
  await popup.getByRole("button",{name:"巴西",exact:true}).click();
  await openIndustry.click();
  assert.equal(await popup.getByRole("group",{name:"企业领域预设"}).getByRole("button").count(),15);
  await popup.getByRole("button",{name:"纺织厂",exact:true}).click();
  assert.equal(await industry.inputValue(),"纺织厂");
  await openIndustry.click();
  await popup.getByRole("button",{name:"取消",exact:true}).click();
  assert.equal(await industry.inputValue(),"纺织厂");
  await page.setViewportSize({width:360,height:740});
  await openCountry.click();
  const bounds=await popup.boundingBox();
  assert(bounds.x>=0 && bounds.x+bounds.width<=360);
  const a=await popup.getByRole("group",{name:"大洲"}).boundingBox(), b=await popup.getByRole("group",{name:"国家及地区"}).boundingBox();
  assert(a.x<b.x && a.y===b.y);
  await page.screenshot({path:join(out,live?"live-narrow.png":"narrow-country.png")});
  await page.keyboard.press("Escape");
  assert.equal(await popup.count(),0);
  assert.equal(await country.inputValue(),"巴西");
  assert.equal(await page.getByText("本轮时间上限",{exact:true}).count(),0);
  await industry.fill("再生纤维分选服务");
  if (!live) {
    const received=page.waitForResponse(r=>r.request().method()==="POST" && r.url()===base+"/api/runs");
    await page.getByRole("button",{name:"开始挖掘",exact:true}).click();
    const posted=await received;
    assert.equal(posted.status(),200);
    const submitted=posted.request().postDataJSON();
    assert.equal(submitted.industry,"再生纤维分选服务");
    assert.equal(submitted.country,"巴西");
    assert.equal("hours" in submitted,false);
    const {id}=await posted.json();
    await until(()=>store.job(id)?.status==="running");
    assert.equal(store.job(id).deadline,0);
    store.db.prepare("UPDATE jobs SET created=? WHERE id=?").run(Date.now()-3*3600000,id);
    await stop();
    await start();
    await until(()=>store.job(id)?.status==="running" && store.job(id).note.includes("恢复"));
    await delay(1250);
    assert.equal(store.job(id).status,"running");
    assert.equal(deadlineReached(store.job(id),Date.now()+86400000),false);
    await api("/api/runs/"+id+"/cancel",{});
    assert.equal(store.job(id).status,"cancelled");
    const runningLegacy=store.insert("discover","摩洛哥","纺织厂",10,2);
    assert.equal(store.job(runningLegacy).deadline-store.job(runningLegacy).created,2*3600000);
    await until(()=>store.job(runningLegacy)?.status==="running");
    store.db.prepare("UPDATE jobs SET deadline=? WHERE id=?").run(Date.now()-1,runningLegacy);
    await until(()=>store.job(runningLegacy)?.status==="partial");
    const {id:oldClient}=await api("/api/runs",{country:"巴西",industry:"再生纤维分选服务",target:10,hours:2});
    assert.equal(store.job(oldClient).deadline,0);
    await api("/api/runs/"+oldClient+"/cancel",{});
  }
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({base,live:!!live,countries:countries.length,
    custom:resolveIndustry("再生纤维分选服务").id,overlappingCustom:resolveIndustry("电子废料分选服务").id,
    textile:resolveIndustry("纺织厂").id,deadline:live?undefined:0}));
} finally {
  await browser.close();
  await stop();
  store?.db.close();
}
