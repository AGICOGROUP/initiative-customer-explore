import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "dotenv";
import { networkInterfaces } from "node:os";
import { z } from "zod";
import { deadlineReached, openWorkspace, type Job } from "./storage";
import { resolveCountry } from "./lib/gazetteer";
import { buildWorkbook } from "./lib/excel";
import { hasDirect } from "./lib/mining/attribution";
import { contactView } from "./lib/contact-quality";
import { createLibrary } from "./lib/library";
import { idleWorkflow } from "./upstream/lib/workflow/graph";
import type { WorkflowNodeState } from "./lib/types";

const base = fileURLToPath(new URL(".", import.meta.url));
const port = Number(process.env.GLOBAL_WORKBENCH_PORT || 3116);
const file = resolve(
  process.env.GLOBAL_WORKBENCH_DB || "data/global-workbench/workspace.sqlite",
);
const store = openWorkspace(file),
  { db } = store;
const library = createLibrary(db);
const hosts = new Set(["127.0.0.1", "localhost"]);
const lan =
  process.env.AGICO_LAN_HOST ||
  (!process.env.GLOBAL_WORKBENCH_DB
    ? parse(
        await readFile(resolve(base, "../.env")).catch(() => Buffer.alloc(0)),
      ).AGICO_LAN_HOST
    : undefined);
if (
  lan &&
  Object.values(networkInterfaces())
    .flat()
    .some((x) => x?.address === lan) &&
  /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(lan)
)
  hosts.add(lan);
const assets = new Map([
  ["/", "index.html"],
  ["/desk.css", "desk.css"],
  ["/desk.js", "desk.js"],
  ["/delivery.js","delivery.js"],
  ["/delivery.css","delivery.css"],
  ["/create-picker.css","create-picker.css"],
]);
const visible = (j: Job) => ({
  id: j.id,
  run: j.run,
  country: j.country,
  industry: j.industry,
  target: j.target,
  kind: j.kind,
  status: j.status,
  phase: j.phase,
  created: j.created,
  updated: j.updated,
  note: clean(j.note),
});
const clean = (s: string) =>
  s.replace(/deepseek|codex|chatgpt|\bgpt\b/gi, "研究服务");
const workflowNodeIds = new Set(idleWorkflow().map(({ id }) => id));
function visibleWorkflow(workflow: WorkflowNodeState[]) {
  // Saved runs can contain nodes from a newer release that has since been rolled back.
  return workflow.filter(({ id }) => workflowNodeIds.has(id));
}
const newRun = z.object({
  country: z.string().trim().min(1).max(60),
  industry: z.string().trim().min(1).max(60),
  target: z.number().int().min(1).max(1000),
});
const contactRequest = z.object({
  companyId: z.string().min(1).max(350).optional(),
});
let child: ChildProcess | undefined,
  active = "",
  stopping = false;
function stopWorker() {
  const worker = child;
  if (!worker) return;
  if (!worker.connected) {
    worker.kill();
    return;
  }
  worker.send("stop", error => { if (error) worker.kill(); });
  const limit = setTimeout(() => worker.kill(), 2500);
  limit.unref();
  worker.once("close", () => clearTimeout(limit));
}
function dispatch() {
  if (child || stopping) return;
  const job = db
    .prepare(
      "SELECT * FROM jobs WHERE status='queued' ORDER BY created,rowid LIMIT 1",
    )
    .get() as Job | undefined;
  if (!job) return;
  const token = randomUUID();
  if (deadlineReached(job)) {
    store.finish(job.id, "partial", "已到时间上限，已保存已有结果", "timed_out");
    return;
  }
  store.tx(() => {
    const start = Date.now();
    store.startProgress(job.id,start);
    db.prepare("UPDATE jobs SET status='running',updated=?,token=? WHERE id=?").run(start, token, job.id);
  });
  store.log(job.id, "启动", {
    phase: job.phase,
    engine: "global-customer-explore",
    revision: "89ba8315",
    pending: store.pending(job.id).length,
  });
  active = job.id;
  const legacyResume=job.phase==="enrich" && !db.prepare("SELECT 1 FROM native_receipts WHERE job=? LIMIT 1").get(job.id)
    && !db.prepare("SELECT 1 FROM native_sessions WHERE job=?").get(job.id);
  child = fork(resolve(base, legacyResume?"worker.ts":"native-worker.ts"), [file, job.id, token], {
    execArgv: ["--import", "tsx"],
    silent: true,
    windowsHide: true,
  });
  child.stderr?.on("data", (buf) =>
    store.log(
      job.id,
      "执行器诊断",
      String(buf)
        .slice(0, 1600)
        .replace(/sk-[\w-]+/g, "[redacted]"),
    ),
  );
  child.stdout?.resume();
  const onError = (e: Error) => store.log(job.id, "执行器异常", e.message);
  child.on("error", onError);
  child.once("close", () => {
    if (store.job(job.id)?.token === token && !stopping) {
      const retries = Number(
        db
          .prepare(
            "SELECT count(*) n FROM audit WHERE job=? AND kind='自动恢复'",
          )
          .get(job.id)?.n,
      );
      if (retries < 2 && !deadlineReached(job)) {
        db.prepare(
          "UPDATE jobs SET status='queued',token='',note='从已保存进度恢复' WHERE id=?",
        ).run(job.id);
        store.log(job.id, "自动恢复", { attempt: retries + 1 });
      } else if (deadlineReached(job)) {
        store.finish(job.id, "partial", "已到时间上限，已保存已有结果", "timed_out");
      } else if (job.kind === "contacts" && !store.contactProgress(job).processed) {
        store.finish(job.id, "failed", "联系人补齐中断");
      } else store.finish(job.id, "partial", "执行器中断，已保存已有结果");
    }
    child = undefined;
    active = "";
    if (!stopping) dispatch();
  });
}
function expire() {
  const j = active && store.job(active);
  if (j && j.status === "running" && deadlineReached(j)) {
    store.finish(j.id, "partial", "已到时间上限，已保存已有结果", "timed_out");
    stopWorker();
  }
  dispatch();
}
const json = (res: ServerResponse, code: number, value: unknown) => {
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(value));
};
async function body(req: IncomingMessage) {
  const parts = [];
  let size = 0;
  for await (const p of req) {
    size += p.length;
    if (size > 5000) throw Error("请求过大");
    parts.push(p);
  }
  return JSON.parse(Buffer.concat(parts).toString());
}
async function handle(req: IncomingMessage, res: ServerResponse) {
  try {
    const host = req.headers.host || "";
    if (![...hosts].some((h) => host === h + ":" + port))
      return json(res, 403, { error: "地址无效" });
    if (
      req.method === "POST" &&
      ((req.headers.origin && req.headers.origin !== "http://" + host) ||
        req.headers["content-type"]?.split(";")[0] !== "application/json")
    )
      return json(res, 403, { error: "请求来源无效" });
    const url = new URL(req.url || "/", "http://" + host),
      path = url.pathname;
    if (req.method === "GET" && assets.has(path)) {
      const fileName = assets.get(path)!,
        content = await readFile(resolve(base, "web", fileName));
      res.writeHead(200, {
        "Content-Type":
          (
            {
              css: "text/css",
              js: "application/javascript",
              html: "text/html",
            } as Record<string, string>
          )[fileName.split(".").pop()!] + "; charset=utf-8",
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy":
          "default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      });
      res.end(content);
      return;
    }
    if (path === "/api/health" && req.method === "GET")
      return json(res, 200, {
        status: "ok",
        controller:"upstream-workbench",
        engine: "global-customer-explore",
        revision: "89ba8315",
        storage: "sqlite",
        progressVersion: 1,
        createFormVersion: 1,
        contactBatchProgress: 1,
        researchMode: "local-executor",
        discoveryStages: 2, autoContacts: true,
        legacy: lan && hosts.has(lan) ? "http://" + lan + ":3115" : "",
      });
    if (path === "/api/library" && req.method === "GET")
      return json(res, 200, library(url.searchParams));
    if (path === "/api/records/clear" && req.method === "POST") {
      z.object({confirm:z.literal("clear-all-records")}).parse(await body(req));
      if (child || !store.clearRecords())
        return json(res, 409, {error:"调查或补齐任务正在执行或排队，请在任务结束后清空。"});
      return json(res, 200, {cleared:true});
    }
    if (path === "/api/runs" && req.method === "GET")
      return json(
        res,
        200,
        (
          db
            .prepare(
              `SELECT j.*, COALESCE(c.saved,0) saved FROM jobs j
               LEFT JOIN (SELECT run,count(*) saved FROM visible_cards GROUP BY run) c ON c.run=j.id
               WHERE j.kind='discover' ORDER BY j.created DESC,j.rowid DESC`,
            )
            .all() as (Job & {saved:number})[]
        ).map(j => ({...visible(j), saved:j.saved})),
      );
    if (path === "/api/runs" && req.method === "POST") {
      const input = newRun.parse(await body(req));
      if (!resolveCountry(input.country))
        return json(res, 400, {
          error: "请输入可识别的国家名称或两位国家代码",
        });
      const id = store.tx(() => {
        const existing = db
          .prepare(
            "SELECT id FROM jobs WHERE kind='discover' AND status IN ('queued','running')",
          )
          .get();
        if (existing) return String(existing.id);
        const paused = db.prepare(`
          SELECT j.id FROM jobs j JOIN job_progress p ON p.job=j.id
          WHERE j.kind='discover' AND j.status='partial' AND p.outcome='research_paused'
            AND j.country=? AND j.industry=? AND j.target=?
          ORDER BY j.created DESC LIMIT 1
        `).get(input.country, input.industry, input.target);
        if (paused) {
          db.prepare("UPDATE jobs SET status='queued',updated=?,note='从已保存进度恢复' WHERE id=?").run(Date.now(), paused.id);
          return String(paused.id);
        }
        return store.insert(
              "discover",
              input.country,
              input.industry,
              input.target,
              null,
            );
      });
      dispatch();
      return json(res, 200, { id });
    }
    const match =
      /^\/api\/runs\/([0-9a-f-]{36})(?:\/(excel|contacts|cancel|log|roster-review))?$/.exec(
        path,
      );
    const j = match && store.job(match[1]);
    if (!match || !j) return json(res, 404, { error: "找不到该任务" });
    const action = match[2];
    if (req.method === "POST" && action === "cancel") {
      if (["running", "queued"].includes(j.status)) {
        store.finish(j.id, "cancelled", "任务已取消，已保存已有结果");
        if (active === j.id) stopWorker();
      }
      return json(res, 200, { id: j.id });
    }
    if (j.kind !== "discover") return json(res, 404, { error: "找不到调查" });
    if (req.method === "POST" && action === "contacts") {

      if (["running", "queued"].includes(j.status))
        return json(res, 409, { error: "请等本轮发现和逐家背调完成" });
      const { companyId } = contactRequest.parse(await body(req));
      const result = store.tx(() => {
        const cards = store.cards(j.id);
        const selection = companyId ? cards.filter((c) => c.id === companyId) : cards;
        if (companyId && !selection.length) return null;
        const batch = !companyId ? store.runContactProgress(j.id) : null;
        if (batch?.scope === "batch" && ["queued","running"].includes(batch.status))
          return { id:batch.id, added:0, reason:"batch-active", batch };
        const paused = db.prepare(`
          SELECT j.id FROM jobs j
          JOIN job_progress p ON p.job=j.id
          JOIN contact_jobs c ON c.job=j.id
          WHERE j.run=? AND j.status='partial' AND p.outcome='research_paused' AND c.scope=?
            AND (? IS NULL OR EXISTS(SELECT 1 FROM items i WHERE i.job=j.id AND i.id=?))
          ORDER BY j.created DESC LIMIT 1
        `).get(j.id, companyId ? "single" : "batch", companyId ?? null, companyId ?? null);
        if (paused) {
          const id = String(paused.id);
          db.prepare("UPDATE jobs SET status='queued',updated=?,note='从已保存进度恢复' WHERE id=?").run(Date.now(), id);
          return { id, added:store.pending(id).length, batch:store.runContactProgress(j.id) };
        }
        const existing = db
          .prepare(
            "SELECT j.id,i.id AS company FROM jobs j JOIN items i ON j.id=i.job WHERE j.run=? AND j.kind='contacts' AND j.status IN ('queued','running')",
          )
          .all(j.id);
        const occupied = new Set(existing.map(row=>row.company));
        const eligible = selection.filter(c=>!c.contacts.some(hasDirect));
        const wanted = eligible.filter(c=>!occupied.has(c.id));
        const alreadyQueued = eligible.length - wanted.length;
        const complete = selection.length - eligible.length;
        if (!wanted.length) return { added:0, alreadyQueued, complete,
          reason:alreadyQueued ? "already-queued" : "no-need" };
        const id = store.insert(
          "contacts",
          j.country,
          j.industry,
          wanted.length,
          8,
          j.id,
        );
        for (const c of wanted)
          db.prepare("INSERT INTO items(job,id) VALUES(?,?)").run(id, c.id);
        db.prepare("INSERT INTO contact_jobs(job,scope,skipped) VALUES(?,?,?)").run(
          id, companyId ? "single" : "batch", alreadyQueued + complete,
        );
        return { id, added:wanted.length, alreadyQueued, complete,
          batch:companyId ? undefined : store.contactProgress(store.job(id)!) };
      });
      if (!result) return json(res, 404, { error: "找不到该企业" });
      dispatch();
      return json(res, 200, result);
    }
    if (req.method !== "GET") return json(res, 405, { error: "请求方式无效" });
    const cards = store.cards(j.id);
    const roster = store.activeRoster(j.id);
    if (action === "roster-review")
      return roster ? json(res,200,JSON.parse(roster.review)) : json(res,404,{error:"没有修订记录"});
    if (action === "excel") {
      const reports = db
        .prepare("SELECT body FROM reports WHERE run=?")
        .get(j.id);
      const archived = roster && url.searchParams.get("original") === "1"
        ? db.prepare("SELECT original_excel FROM roster_versions WHERE run=? AND version=?").get(j.id,roster.version)?.original_excel
        : undefined;
      if(!archived && db.prepare("SELECT 1 FROM native_sessions WHERE job=?").get(j.id)){
        const {exportFile}=createRequire(import.meta.url)("./native-build/routes.cjs");
        const response:Response=await exportFile(new Request("http://workbench.local/api/export",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({task:{country:j.country,industry:j.industry,createdAt:new Date(j.created).toISOString(),companies:cards.map(contactView),reports:reports?JSON.parse(String(reports.body)):[]}})}));
        res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));return;
      }
      const xlsx = archived instanceof Uint8Array ? Buffer.from(archived) : await buildWorkbook({
        country: j.country,
        industry: j.industry,
        createdAt: new Date(j.created).toISOString(),
        companies: cards.map(contactView),
        reports: reports ? JSON.parse(String(reports.body)) : [],
      });
      res.writeHead(200, {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition":
          "attachment; filename*=UTF-8''" +
          encodeURIComponent(
            j.country + "-" + j.industry + "-" + j.id.slice(0, 8) + ".xlsx",
          ),
        "Cache-Control": "no-store",
      });
      res.end(xlsx);
      return;
    }
    if (action === "log")
      return json(
        res,
        200,
        db
          .prepare(
            "SELECT a.ts,a.kind,a.body FROM audit a JOIN jobs j ON j.id=a.job WHERE j.run=? ORDER BY a.seq DESC LIMIT 100",
          )
          .all(j.id)
          .map((r) => ({
            time: r.ts,
            kind: r.kind,
            detail: clean(String(r.body)),
          })),
      );
    const follow = (
      db
        .prepare(
          "SELECT * FROM jobs WHERE run=? AND kind='contacts' ORDER BY created DESC LIMIT 8",
        )
        .all(j.id) as Job[]
    ).map(sub => {
      const progress = store.taskProgress(sub,0);
      return {...visible(sub), progress,
        companyId: progress.scope === "single"
          ? db.prepare("SELECT id FROM items WHERE job=? LIMIT 1").get(sub.id)?.id
          : undefined};
    });
    const meta=db.prepare("SELECT workflow,interpretation FROM delivery_meta WHERE run=?").get(j.id);
    const reportsRow=db.prepare("SELECT body FROM reports WHERE run=?").get(j.id);
    const oldMeta=(!meta && reportsRow) ? db.prepare("SELECT json_extract(body,'$.workflow') AS workflow FROM audit WHERE job=? AND kind='发现完成' ORDER BY seq DESC LIMIT 1").get(j.id) : undefined;
    const nativeState = JSON.parse(String(db.prepare("SELECT view FROM native_sessions WHERE job=?").get(j.id)?.view || "null"));
    if (Array.isArray(nativeState?.workflow)) {
      nativeState.workflow = visibleWorkflow(nativeState.workflow);
    }
    const sites = new Set(
      cards
        .flatMap((c) => [c.address, ...c.sites])
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    );
    return json(res, 200, {
      job: { ...visible(j), progress: { ...store.taskProgress(j,Number(db.prepare("SELECT count(*) AS n FROM cards WHERE run=?").get(j.id)?.n ?? 0)), visibleCards: cards.length } },
      cards: cards.map(contactView),
      follow,
      reports:JSON.parse(clean(String(reportsRow?.body || "[]"))),
      workflow:visibleWorkflow(JSON.parse(clean(String(meta?.workflow || oldMeta?.workflow || "[]")))),
      interpretation:clean(String(meta?.interpretation || "")),
      nativeState,
      contactBatch: store.runContactProgress(j.id),
      ...(roster ? {rosterVersion:roster.version} : {}),
      summary: {
        companies: cards.length,
        sites: (store.taskProgress(j,cards.length).outcome === "discovery_only" || store.taskProgress(j,cards.length).scope==="key_roles") ? cards.reduce((n,c)=>n+Number(Boolean(c.address))+c.sites.length,0) : sites.size,
        people: cards.filter((c) => c.contacts.some((p) => p.name)).length,
        direct: cards.filter((c) => c.contacts.some(hasDirect)).length,
      },
    });
  } catch (e) {
    if (!res.headersSent)
      json(
        res,
        e instanceof z.ZodError || e instanceof SyntaxError ? 400 : 500,
        {
          error:
            e instanceof z.ZodError
              ? "输入条件无效"
              : "操作未完成，请查看后台记录",
        },
      );
  }
}
const servers = [];
for (const host of [...hosts].filter((x) => x !== "localhost")) {
  const server = http.createServer(handle);
  await new Promise<void>((ok, fail) => {
    server.once("error", fail);
    server.listen(port, host, ok);
  });
  servers.push(server);
}
db.prepare(
  "UPDATE jobs SET status='queued',token='',note='从已保存进度恢复' WHERE status='running'",
).run();
const prune = () =>
  db.prepare("DELETE FROM audit WHERE ts<?").run(Date.now() - 15 * 86400000);
prune();
setInterval(prune, 3600000).unref();
setInterval(expire, 1000).unref();
dispatch();
for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, () => {
    stopping = true;
    stopWorker();
    process.exit(0);
  });
