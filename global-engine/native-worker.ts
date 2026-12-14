// The upstream React controller owns sequencing. This host supplies its real route
// handlers and persists completed requests so a browser or worker restart can replay them.
import concurrency from "./concurrency.json" with { type: "json" };
import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import { openWorkspace } from "./storage";
import type { Company } from "./lib/types";
import { hasDirect } from "./lib/mining/attribution";
const routes = createRequire(import.meta.url)("./native-build/routes.cjs");
const [file, id, token] = process.argv.slice(2),
  store = openWorkspace(file),
  db = store.db,
  job = store.job(id)!;
const manual = job.kind === "contacts";
const shutdown = new AbortController();
process.on("message", message => {
  if (message === "stop") shutdown.abort();
});
function commit(fn: () => void) {
  store.tx(() => {
    if (store.job(id)?.token !== token) throw Error("任务已交接");
    fn();
  });
}
const bundle = readFileSync(
  new URL("./native-build/controller.js", import.meta.url),
);
const original = manual
  ? store
      .cards(job.run)
      .filter((c) =>
        db.prepare("SELECT 1 FROM items WHERE job=? AND id=?").get(id, c.id),
      )
  : [];
function saveDiscovery(result: any) {
  for (const c of result.companies) {
    store.save(job.run, c);
    db.prepare("INSERT OR IGNORE INTO items(job,id) VALUES(?,?)").run(id, c.id);
  }
  db.prepare("INSERT OR REPLACE INTO reports VALUES(?,?)").run(
    job.run,
    JSON.stringify(result.reports),
  );
  db.prepare("INSERT OR REPLACE INTO delivery_meta VALUES(?,?,?)").run(
    job.run,
    JSON.stringify(result.workflow),
    result.resolved.interpretation,
  );
  db.prepare("UPDATE jobs SET phase='enrich',updated=? WHERE id=?").run(
    Date.now(),
    id,
  );
}
function event(kind: string, data: unknown) {
  commit(() => store.log(id, kind, data));
}
async function fillRoles(){
  const pending=store.pending(id);
  const cards=new Map(store.cards(job.run).map(c=>[c.id,c]));
  const meta=db.prepare("SELECT * FROM delivery_meta WHERE run=?").get(job.run);
  const reports=JSON.parse(String(db.prepare("SELECT body FROM reports WHERE run=?").get(job.run)?.body||"[]"));
  const missingLinkedIn=new Set(db.prepare("SELECT DISTINCT json_extract(body,'$.id') AS id FROM audit WHERE job=? AND kind='研究执行' AND json_extract(body,'$.linkedin.complete')=0").all(id).map(r=>String(r.id)));
  const incomplete=!manual&&reports.some((r:{ok:boolean})=>!r.ok);
  function update(final=false){
    const progress=store.taskProgress(store.job(id)!,cards.size);
    const status="联系人核查 "+progress.processed+"/"+progress.total+" 家"+(progress.errors?" · 异常 "+progress.errors+" 家":"");
    if(!manual){
      const workflow=JSON.parse(String(meta?.workflow||"[]")).map((n:any)=>n.id==="write"?{...n,title:"名单冻结"}:n);
      for(const [key,title] of [["linkedin","领英核查"],["enrich","任职核验"],["contacts","直联与转接"]]){
        workflow.push({id:key,title,kind:"enrichment",status:!progress.total?"skipped":final?(progress.errors||key==="linkedin"&&missingLinkedIn.size?"failed":"done"):"running",detail:status});
      }
      db.prepare("INSERT OR REPLACE INTO native_sessions VALUES(?,?)").run(id,JSON.stringify({phase:final?"done":"enriching",workflow,status,doneCount:progress.processed,interpretation:meta?.interpretation}));
    }
    db.prepare("UPDATE jobs SET note=?,updated=? WHERE id=?").run(status,Date.now(),id);
    if(final){
      const list=[...cards.values()];
      store.finish(id,incomplete||progress.errors||missingLinkedIn.size?"partial":"done",status+" · 名单中 "+list.filter(c=>c.contacts.length).length+" 家有联系人，"+list.filter(c=>c.contacts.some(hasDirect)).length+" 家有本人直联"+(missingLinkedIn.size?" · 领英检索回执不全 "+missingLinkedIn.size+" 家":"")+(incomplete?" · 公司发现仍有渠道缺口":""));
    }
  }
  commit(()=>update());
  async function lane(){
    while(pending.length&&!shutdown.signal.aborted&&!routes.researchBlocked()){
      const cid=pending.shift()!;
      const c=cards.get(cid);
      event("联系人检索开始",{id:cid,name:c?.name});
      let next:Company|undefined,issue="";
      try{
        if(!c)throw Error("企业不在冻结名单");
        next=await routes.researchKeyRoles(c,shutdown.signal);
        const receipt=db.prepare("SELECT json_extract(body,'$.linkedin.complete') AS ok FROM audit WHERE job=? AND kind='研究执行' AND json_extract(body,'$.id')=? AND json_extract(body,'$.kind')='职位与渠道核验' ORDER BY seq DESC LIMIT 1").get(id,cid);
        if(receipt?.ok!==1)missingLinkedIn.add(cid);
        else missingLinkedIn.delete(cid);
      }catch(e){
        if(routes.researchBlocked()||shutdown.signal.aborted)return;
        issue=String(e).slice(0,280);
      }
      shutdown.signal.throwIfAborted();
      commit(()=>{
        const changedFields=(["website","contacts","emails","phones","name","brandNames","groupRelations","registeredName","signingNotes"] as const).filter(k=>c&&next&&JSON.stringify(c[k])!==JSON.stringify(next[k]));
        if(next){store.save(job.run,next);cards.set(cid,next)}
        store.settleItem(id,cid,!next?"error":changedFields.length?"changed":"unchanged");
        store.recordCompletion(id,Date.now());
        store.log(id,"逐企回收",{id:cid,changedFields,issue,people:next?.contacts.length,direct:next?.contacts.filter(hasDirect).length});
        update();
      });
    }
  }
  const workers=await Promise.allSettled(Array.from({length:Math.min(concurrency.companies,pending.length)},lane));
  const failed=workers.find(w=>w.status==="rejected");
  if(failed)throw failed.reason;
  shutdown.signal.throwIfAborted();
  if(routes.researchBlocked())throw Error(routes.researchBlocked());
  commit(()=>update(true));
}
async function execute() {
  routes.watchSearch((result: unknown) => {
    if (!shutdown.signal.aborted) event("网页搜索", result);
  });
  routes.configureResearch({
    signal: shutdown.signal,
    load: (key: string) => {
      const row = db.prepare("SELECT receipt FROM native_receipts WHERE job=? AND step='research' AND company=?").get(id, key);
      return row ? JSON.parse(String(row.receipt)) : undefined;
    },
    save: (key: string, value: unknown) => {
      if (!shutdown.signal.aborted) commit(() =>
        db.prepare("INSERT OR REPLACE INTO native_receipts VALUES(?,'research',?,?)").run(id, key, JSON.stringify(value)));
    },
    log: (value: unknown) => {
      if (!shutdown.signal.aborted) event("研究执行", value);
    },
  });
  if (!manual && job.phase === "discover") {
    process.once("disconnect", () => shutdown.abort());
    const result = await routes.discoverOperators(job.country, job.industry, job.target, shutdown.signal,
      (message:string,done:number,total:number) => commit(() => {
        store.discoveryProgress(id,{stage:"regional",found:0,done,total});
        db.prepare("UPDATE jobs SET note=?,updated=? WHERE id=?").run(message,Date.now(),id);
        store.log(id,"进度",{message,done,total});
      }));
    shutdown.signal.throwIfAborted();
    commit(() => {
      saveDiscovery(result);
      db.prepare("INSERT OR REPLACE INTO native_sessions VALUES(?,?)").run(id,JSON.stringify({phase:"enriching",workflow:result.workflow}));
      db.prepare("UPDATE job_progress SET found=?,scope='key_roles' WHERE job=?").run(result.companies.length,id);
      store.log(id,"第一阶段名单冻结",{companies:result.companies.length,reports:result.reports});
    });
  }
  if(manual||db.prepare("SELECT 1 FROM job_progress WHERE job=? AND scope='key_roles'").get(id)){
    if(job.phase!=="discover")process.once("disconnect",()=>shutdown.abort());
    return fillRoles();
  }
  const browser = await chromium.launch({
    channel: "msedge",
    headless: true,
    args: [
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
    ],
  });
  const page = await browser.newPage();
  let fatal = "",
    errors = 0;
  try {
    process.once("disconnect", () => {
      shutdown.abort();
      void browser.close().finally(() => process.exit(1));
    });
    await page.route("**/*", async (route) => {
      const req = route.request(),
        url = new URL(req.url()),
        step = url.pathname.split("/").pop()!;
      try {
        if (url.origin !== "http://workbench.local") return await route.abort();
        if (url.pathname === "/")
          return await route.fulfill({
            contentType: "text/html; charset=utf-8",
            body: '<!doctype html><meta charset="utf-8"><div id="native"></div><script src="/app.js"></script>',
          });
        if (url.pathname === "/app.js")
          return await route.fulfill({
            contentType: "text/javascript",
            body: bundle,
          });
        if (
          !["discover", "enrich", "contacts"].includes(step) ||
          req.method() !== "POST"
        )
          return await route.abort();
        const payload = req.postDataJSON(),
          cid = payload.company?.id || "";
        const cached = db
          .prepare(
            "SELECT receipt FROM native_receipts WHERE job=? AND step=? AND company=?",
          )
          .get(id, step, cid);
        let body = String(cached?.receipt ?? ""),
          status = 200;
        if (!cached) {
          event("原版请求", {
            step,
            company: payload.company?.name || "",
            id: cid,
          });
          const executeStep = () => routes[step](
            new Request(req.url(), {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(payload),
              signal: shutdown.signal,
            }),
          );
          const company = payload.company as Company | undefined;
          const needsContactResearch = step === "contacts" && company
            && !(company.website && company.emails?.length && company.contacts?.some(hasDirect));
          const res: Response = company && (step === "enrich" || needsContactResearch)
            ? await routes.withCompanyResearch({
                id: cid,
                name: company.name,
                country: company.country,
                website: company.website,
                address: company.address,
                industry: company.industry,
                stage: step,
              }, executeStep)
            : await executeStep();
          status = res.status;
          if (step === "discover" && res.ok && res.body) {
            const reader = res.body
              .pipeThrough(new TextDecoderStream())
              .getReader();
            let pending = "";
            while (true) {
              const block = await reader.read();
              if (block.done) break;
              body += block.value;
              pending += block.value;
              const lines = pending.split("\n");
              pending = lines.pop()!;
              for (const line of lines) {
                if (!line.trim()) continue;
                const e = JSON.parse(line);
                if (e.type === "progress") {
                  commit(() => {
                    db.prepare(
                      "UPDATE jobs SET note=?,updated=? WHERE id=?",
                    ).run(e.message, Date.now(), id);
                    store.log(id, "进度", e);
                  });
                }
              }
            }
          } else body = await res.text();
          if (routes.researchBlocked()) throw Error(routes.researchBlocked());
          const delivered =
            step === "discover"
              ? body
                  .trim()
                  .split("\n")
                  .map((x) => JSON.parse(x))
                  .find((x) => x.type === "result")?.result
              : null;
          const packet = step === "discover" ? null : JSON.parse(body);
          const valid =
            res.ok &&
            (step === "discover"
              ? !!delivered
              : packet?.company && !packet.message);
          if (!valid) errors++;
          commit(() => {
            if (valid)
              db.prepare(
                "INSERT OR REPLACE INTO native_receipts VALUES(?,?,?,?)",
              ).run(id, step, cid, body);
            if (delivered) saveDiscovery(delivered);
            if (packet?.company && cid) {
              const c = { ...packet.company, id: cid };
              const fields = (
                [
                  "website",
                  "address",
                  "sites",
                  "phones",
                  "emails",
                  "contacts",
                  "developments",
                ] as const
              ).filter(
                (k) =>
                  JSON.stringify(c[k]) !== JSON.stringify(payload.company[k]),
              );
              if (manual || step === "enrich") {
                store.settleItem(
                  id,
                  cid,
                  !valid ? "error" : fields.length ? "changed" : "unchanged",
                );
                store.recordCompletion(id, Date.now());
              }
              store.save(job.run, c);
              store.log(id, "逐企回收", {
                id: cid,
                step,
                name: c.name,
                changedFields: fields,
                contacts: c.contacts,
                sources: c.sources,
              });
            }
            if (!valid)
              store.log(id, "原版异常", {
                step,
                status,
                cid,
                message: packet?.message || "未获得正常回执",
              });
          });
        } else if (step === "discover") {
          const result = body
            .trim()
            .split("\n")
            .map((x) => JSON.parse(x))
            .find((x) => x.type === "result")?.result;
          for (const c of result?.companies || [])
            routes.allowWebsite(c.website);
        }
        return await route.fulfill({
          status,
          contentType:
            step === "discover" ? "application/x-ndjson" : "application/json",
          body,
        });
      } catch (e) {
        fatal = String(e).slice(0, 400);
        await route.abort().catch(() => {});
      }
    });
    if (manual) {
      for (const c of original) routes.allowWebsite(c.website);
      await page.addInitScript(
        (item) =>
          localStorage.setItem("huanqiu-tuoke-tasks", JSON.stringify([item])),
        {
          id,
          country: job.country,
          industry: job.industry,
          createdAt: new Date().toISOString(),
          companies: original,
          reports: [],
          interpretation: "",
          elapsedMs: 0,
        },
      );
    }
    page.on("pageerror", (e) => {
      fatal = e.message;
    });
    await page.goto("http://workbench.local/");
    if (manual) {
      await page
        .locator("aside button")
        .filter({ hasText: job.country + " · " + job.industry })
        .last()
        .click();
      const btn = page
        .locator("main button")
        .filter({ hasText: "补齐联系人" })
        .first();
      if (!(await btn.isEnabled())) {
        commit(() => {
          for (const cid of store.pending(id))
            store.settleItem(id, cid, "unchanged");
          store.finish(id, "done", "资料已齐，无须补齐");
        });
        return;
      }
      await btn.click();
    } else {
      await page.locator("#country").fill(job.country);
      await page.locator("#industry").fill(job.industry);
      await page
        .getByRole("textbox", { name: "自定义家数" })
        .fill(String(job.target));
      await page.locator("button[type=submit]").click();
    }
    let last = "";
    while (true) {
      shutdown.signal.throwIfAborted();
      if (routes.researchBlocked()) throw Error(routes.researchBlocked());
      if (fatal) throw Error(fatal);
      const s = await page.evaluate(() => (window as any).nativeSnapshot);
      if (s && JSON.stringify(s) !== last) {
        last = JSON.stringify(s);
        commit(() => {
          db.prepare("INSERT OR REPLACE INTO native_sessions VALUES(?,?)").run(
            id,
            last,
          );
          if (s.phase !== "discovering")
            db.prepare("UPDATE jobs SET note=?,updated=? WHERE id=?").run(
              s.status,
              Date.now(),
              id,
            );
        });
      }
      if (s?.phase === "error") throw Error(s.error || s.status);
      if (
        s?.phase === "done" &&
        (!manual || s.status.includes("联系人补齐结束"))
      )
        break;
      await delay(250);
    }
    commit(() => {
      if (manual)
        for (const cid of store.pending(id))
          store.settleItem(id, cid, "unchanged");
      store.finish(
        id,
        errors ? "partial" : "done",
        errors
          ? "部分公开资料读取未完成"
          : manual
            ? "本批联系人补齐已完成"
            : "调查已完成",
      );
    });
  } finally {
    shutdown.abort();
    await browser.close();
  }
}
try {
  await execute();
} catch (e) {
  if (store.job(id)?.token === token) {
    const paused = routes.researchBlocked();
    commit(() =>
      store.finish(
        id,
        paused || store.cards(job.run).length ? "partial" : "failed",
        paused || String(e).slice(0, 400),
        paused ? "research_paused" : undefined,
      ),
    );
  }
} finally {
  db.close();
  process.disconnect?.();
}
