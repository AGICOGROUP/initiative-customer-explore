import "dotenv/config";
import http from "node:http";
import next from "next";
import {
  randomBytes,
  createHmac,
  createHash,
  timingSafeEqual,
} from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { isAbsolute, resolve } from "node:path";
import { ResetConflict, resetState, resetWorkbench } from "./workbench-reset";
import { networkInterfaces } from "node:os";
import { openDB, migrate } from "./db";
import { Store } from "./store";
import { Worker } from "./worker";
import { csvCell, inputSchema, type Dossier } from "./domain";
import { isRecoverableKeyContact } from "./key-contacts";
import { buildContactCandidates, contactTargets } from "./contact-research";
import { defaultResearchWorkflow } from "./research-workflow";
import { codexThread } from "./agent";
import { RemoteRuns, remoteEvent, remoteResult } from "./remote-runs";
import { customerGrade } from "./customer-grade";
import { customerWorkbook } from "./customer-workbook";
import { disclosedDossier } from "./disclosures";
import { CompanyFollowUp, type FollowUpCard } from "./company-follow-up";
import { pruneTaskAudit, readTaskAudit } from "./task-audit";
import { z } from "zod";

const port = Number(process.env.PORT || 3100);
const host = process.env.AGICO_LAN_HOST?.trim() || "127.0.0.1";
const onLan = host !== "127.0.0.1";
const remoteMode = process.env.AGICO_WEB_MODE === "remote";
const runnerToken = process.env.AGICO_RUNNER_TOKEN || "";
if (remoteMode && runnerToken.length < 32)
  throw Error("远程工作台需要至少 32 字符的 AGICO_RUNNER_TOKEN");
const thread = remoteMode ? undefined : codexThread();
if (onLan) {
  const iface = Object.values(networkInterfaces())
    .flat()
    .find(
      (entry) =>
        entry?.family === "IPv4" && !entry.internal && entry.address === host,
    );
  if (!iface || !/^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(host))
    throw Error("AGICO_LAN_HOST 必须是本机网卡的私有 IPv4 地址");
  if (!remoteMode && !thread)
    throw Error("局域网试用须设置 AGICO_CODEX_THREAD_ID");
}
const address = `http://${host}:${port}`;
const corePath = process.env.AGICO_CORE_DB;
const runnerDir = process.env.AGICO_RUNNER_DIR;
const lockPort = Number(process.env.AGICO_WORKBENCH_CORE_LOCK_PORT);
const resetSettings = remoteMode && corePath && runnerDir && isAbsolute(corePath) &&
  isAbsolute(runnerDir) && Number.isInteger(lockPort) && lockPort >= 1024 && lockPort <= 65535 &&
  !process.env.DATABASE_URL?.startsWith("postgres") &&
  resolve(corePath) !== resolve(process.env.DATABASE_URL || "data/web-queue")
  ? { corePath, runnerDir, lockPort, backupRoot: resolve("data/reset-backups") }
  : undefined;
let confirmation: { token: string; revision: string; expires: number } | undefined;
let workbenchMutation = Promise.resolve();

async function beginWorkbenchMutation() {

  // Serialize task creation/continuation from their source reads through
  // persistence, so a concurrent clear cannot remove a new task's parent.
  const previous = workbenchMutation;
  let finish!: () => void;
  workbenchMutation = new Promise<void>(resolve => { finish = resolve; });
  await previous;
  return finish;
}


function isLocalOperator(req: http.IncomingMessage, userRole: string) {
  const peer = req.socket.remoteAddress?.replace(/^::ffff:/, "");
  return userRole === "operator" && req.headers.host === `${host}:${port}` &&
    (peer === host || peer === "127.0.0.1" || peer === "::1") &&
    !["forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip"]
      .some(header => header in req.headers);
}

function canReset(req: http.IncomingMessage, userRole: string) {
  return !!resetSettings && isLocalOperator(req,userRole);
}

const db = await openDB(
  process.env.DATABASE_URL || (remoteMode ? "data/web-queue" : undefined),
);
await migrate(db);
const pruneAudit = () => pruneTaskAudit(db).catch(() => console.error("任务审计清理失败"));
const auditRetentionInterval = setInterval(pruneAudit, 60 * 60 * 1000).unref();
const store = new Store(db);
const remote = remoteMode ? new RemoteRuns(db) : undefined;
if (remote) await remote.migrate();
const worker = remote ? undefined : new Worker(store);
const rawCardsFor = (id?: string, companyId?: string) =>
  remote ? remote.cards(id, companyId) : store.cards(id, companyId ? [companyId] : undefined);
const followUp = new CompanyFollowUp(db, async (id, runId) =>
  (await rawCardsFor(runId, id) as FollowUpCard[]).find(card => card.id === id),
  undefined, undefined, async runId => await rawCardsFor(runId) as FollowUpCard[]);
await followUp.recover();
const cardsFor = async (id?: string) => followUp.project(await rawCardsFor(id) as FollowUpCard[]);
const followUpInterval = setInterval(() => followUp.tick().catch(() => console.error("二次背调队列异常")), 1000);
const followUpSubmission = z.object({ runId: z.uuid().optional(), requestId: z.uuid(), purpose:z.enum(["contacts","full"]).default("contacts") });
await mkdir("data", { recursive: true });
let secret = process.env.SESSION_SECRET;
if (!secret) {
  try {
    secret = await readFile("data/session-secret", "utf8");
  } catch {
    secret = randomBytes(48).toString("hex");
    await writeFile("data/session-secret", secret, { mode: 0o600 });
  }
}
const sign = (s: string) =>
  createHmac("sha256", secret!).update(s).digest("base64url");
function role(req: http.IncomingMessage) {
  if (!process.env.APP_PASSWORD) return "operator";
  const token =
    req.headers.cookie
      ?.split(";")
      .map((x) => x.trim())
      .find((x) => x.startsWith("session="))
      ?.slice(8) || "";
  const [body, sig] = token.split(".");
  if (
    !body ||
    !sig ||
    sig.length !== sign(body).length ||
    !timingSafeEqual(Buffer.from(sig), Buffer.from(sign(body)))
  )
    return "";
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString());
    return data.exp > Date.now() ? data.role : "";
  } catch {
    return "";
  }
}
async function body(req: http.IncomingMessage, limit = 20_000) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > limit) throw Error("请求过大");
    chunks.push(part);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}
const app = next({
  dev: !process.argv.includes("--production"),
  port,
  hostname: host,
});
await app.prepare();
const handle = app.getRequestHandler();
// 本地模式只有本进程拥有嵌入式数据库；恢复保留的步骤，不把中断报为成功。
if (worker)
  await db.query(
    "UPDATE runs SET status='queued',stage='从检查点恢复' WHERE status='running'",
  );
const interval =
  worker &&
  setInterval(
    () => worker.tick().catch((e) => console.error("worker:", String(e))),
    1500,
  );
const server = http.createServer(async (req, res) => {
  if (onLan && !remote && req.headers.host !== `${host}:${port}`) {
    res.writeHead(403).end();
    return;
  }
  const url = new URL(req.url || "/", address);
  // Keep previously shared run links and the explicit archive entry on the classic service.
  if (port === 3115 && req.method === "GET" && url.pathname === "/" && !url.search) {
    try {
      const health=await fetch("http://127.0.0.1:3116/api/health",{signal:AbortSignal.timeout(1200)});
      if(health.ok && (await health.json()).engine === "global-customer-explore"){
        res.writeHead(302,{Location:`http://${host}:3116/`,"Cache-Control":"no-store"});res.end();return;
      }
    }catch { /* The archive remains available when the new website is offline. */ }
  }
  if (!url.pathname.startsWith("/api/")) return handle(req, res);
  const send = (data: unknown, status = 200) => {
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify(data));
  };
  let finishMutation: (() => void) | undefined;
  try {
    if (url.pathname.startsWith("/api/runner/")) {
      if (!remote) return send({ error: "接口不存在" }, 404);
      const digest = (value: string) =>
        createHash("sha256").update(value).digest();
      if (
        !timingSafeEqual(
          digest(req.headers.authorization || ""),
          digest(`Bearer ${runnerToken}`),
        )
      )
        return send({ error: "执行器身份无效" }, 401);
      if (url.pathname === "/api/runner/claim" && req.method === "POST") {
        const { owner } = await body(req);
        if (typeof owner !== "string" || !/^[a-z0-9-]{1,100}$/i.test(owner))
          return send({ error: "执行器编号无效" }, 400);
        if (req.headers["x-agico-test-latest-only"] === "1")
          return send({ error: "旧版自动清理执行器不能领取历史保留任务" }, 409);
        return send({ task: await remote.claim(owner) });
      }
      const callback = url.pathname.match(
        /^\/api\/runner\/runs\/([a-f0-9-]{36})\/(events|result)$/,
      );
      if (callback) {
        const [, id, action] = callback;
        if (action === "events" && req.method === "POST") {
          const accepted = await remote.event(
            id,
            remoteEvent.parse(await body(req, 100_000)),
          );
          return send({ accepted }, accepted ? 200 : 409);
        }
        if (action === "result" && req.method === "PUT") {
          const accepted = await remote.publish(
            id,
            remoteResult.parse(await body(req, 10_000_000)),
          );
          return send({ accepted }, accepted ? 200 : 409);
        }
      }
      return send({ error: "接口不存在" }, 404);
    }
    if (
      req.method !== "GET" &&
      req.headers.origin &&
      req.headers.origin !== `http://${req.headers.host}` &&
      req.headers.origin !== `https://${req.headers.host}`
    )
      return send({ error: "来源无效" }, 403);
    if (url.pathname === "/api/session" && req.method === "POST") {
      const value = await body(req);
      let r = "";
      if (
        !process.env.APP_PASSWORD ||
        value.password === process.env.APP_PASSWORD
      )
        r = "operator";
      else if (
        process.env.APP_READONLY_PASSWORD &&
        value.password === process.env.APP_READONLY_PASSWORD
      )
        r = "viewer";
      if (!r) return send({ error: "密码错误" }, 401);
      const token = Buffer.from(
        JSON.stringify({ role: r, exp: Date.now() + 8 * 3600000 }),
      ).toString("base64url");
      res.setHeader(
        "Set-Cookie",
        `session=${token}.${sign(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800`,
      );
      return send({ role: r });
    }
    const r = role(req);
    if (!r) return send({ error: "请登录" }, 401);
    if (req.method !== "GET" && r !== "operator")
      return send({ error: "只读账号无法修改任务" }, 403);
    const audit = /^\/api\/diagnostics\/runs\/([a-f0-9-]{36})$/.exec(url.pathname);
    if (audit && req.method === "GET") {
      if (!isLocalOperator(req,r)) return send({error:"仅工作台所在电脑的操作员可查阅后台日志"},403);
      const cursor=url.searchParams.get("after") ?? "0";
      if (!z.uuid().safeParse(audit[1]).success || !/^\d{1,19}$/.test(cursor) || BigInt(cursor) > 9223372036854775807n)
        return send({error:"任务编号或日志游标无效"},400);
      res.setHeader("Cache-Control","private, no-store");
      return send(await readTaskAudit(db,audit[1],cursor));
    }
    if (url.pathname === "/api/workbench/reset" && req.method === "POST") {
      if (!resetSettings || !canReset(req, r) || req.headers.origin !== address ||
          (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin"))
        return send({ error: "请在工作台所在电脑，以操作员身份执行清空" }, 403);
      const value = await body(req, 1024);
      if (value?.action === "preview") {
        const state = await resetState(db);
        if (state.busy) return send({ error: "有正在运行或排队的任务，请等任务结束" }, 409);
        const token = randomBytes(32).toString("base64url");
        confirmation = { token, revision: state.revision, expires: Date.now() + 120_000 };
        return send({ token, tasks: state.count });
      }
      finishMutation = await beginWorkbenchMutation();
      if (value?.action !== "confirm" || !confirmation ||
          confirmation.token !== value.token || confirmation.expires < Date.now())
        return send({ error: "清空确认已失效，请重新打开确认" }, 409);
      const { revision } = confirmation;
      confirmation = undefined;
      try {
        return send(await resetWorkbench(db, resetSettings, revision));
      } catch (error) {
        if (error instanceof ResetConflict) return send({ error: error.message }, 409);
        console.error("工作台清空失败", error);
        return send({ error: error instanceof Error && error.message.startsWith("清空未完成")
          ? error.message : "清空失败，请检查工作台日志并刷新核对记录" }, 500);
      }
    }
    if (url.pathname === "/api/backup" && req.method === "POST") {
      if (remote) return send({ error: "公司站点请使用持久数据卷备份" }, 404);
      await mkdir("backups", { recursive: true });
      const snapshot = await db.query<any>(
        `SELECT json_build_object('runs',(SELECT COALESCE(json_agg(t),'[]') FROM runs t),'companies',(SELECT COALESCE(json_agg(t),'[]') FROM companies t),'versions',(SELECT COALESCE(json_agg(t),'[]') FROM versions t),'run_customers',(SELECT COALESCE(json_agg(t),'[]') FROM run_customers t),'events',(SELECT COALESCE(json_agg(t),'[]') FROM events t),'sources',(SELECT COALESCE(json_agg(t),'[]') FROM sources t),'search_scopes',(SELECT COALESCE(json_agg(t),'[]') FROM search_scopes t),'research_candidates',(SELECT COALESCE(json_agg(t),'[]') FROM research_candidates t)) AS tables`,
      );
      const file = `backups/research-${Date.now()}.json.gz`;
      await writeFile(
        file,
        gzipSync(
          JSON.stringify({
            format: 1,
            createdAt: new Date().toISOString(),
            tables: snapshot.rows[0].tables,
          }),
        ),
      );
      return send({ file });
    }
    if (url.pathname === "/api/health")
      return send({
        status: "ok",
        role: r,
        canReset: canReset(req, r),
        database: process.env.DATABASE_URL?.startsWith("postgres")
          ? "PostgreSQL"
          : "本地 PostgreSQL (PGlite)",
        remote: Boolean(remote),
        latestTestOnly: false,
        runnerOnline: remote ? await remote.online() : undefined,
        engine: remote
          ? "本机 Codex 执行器"
          : thread
            ? "本机指定 Codex 对话 · 真实网页搜索"
            : "Codex CLI · 真实网页搜索",
        outreach: false,
      });
    if (url.pathname === "/api/runs" && req.method === "GET")
      return send(await store.listRuns(url.searchParams.get("summary") === "1"));
    if (url.pathname === "/api/runs" && req.method === "POST") {
      const v = await body(req, 96_000);
      finishMutation = await beginWorkbenchMutation();
      let input = inputSchema.parse(v.input);
      if (input.workflow === "customer-explore-plus")
        return send({error:"旧版 Plus 仅用于已保存任务，新的水泥任务请使用普通入口"},400);
      if (input.mode === "contacts") {
        if (input.sourceRunId) {
          const original = await store.run(input.sourceRunId);
          if (!original || !["completed", "partial"].includes(original.status))
            return send({ error: "请选择已交付的原任务" }, 400);
          const targets = contactTargets(await cardsFor(original.id));
          if (!targets.length) return send({ error: "原任务没有可补全的企业档案" }, 400);
          input = inputSchema.parse({ ...input, country: original.input.country, type: original.input.type,
            product: original.input.product, contactCompanies: targets });
        }
        input.target = buildContactCandidates(input.contactCompanies ?? []).length;
      }
      return send(await store.submitRun(v.key, defaultResearchWorkflow(input)), 201);
    }
    if (url.pathname === "/api/stats")
      return send(
        await (remote || store).stats(
          url.searchParams.get("date") ||
            new Date().toLocaleDateString("en-CA", {
              timeZone: "Asia/Shanghai",
            }),
        ),
      );
    if (url.pathname === "/api/customers") return send(await cardsFor());
    const contactFill = /^\/api\/runs\/([a-f0-9-]{36})\/contact-fill$/.exec(url.pathname);
    if (contactFill && (req.method === "GET" || req.method === "POST")) {
      const id = contactFill[1];
      const submit = req.method === "POST";
      const value = submit ? followUpSubmission.pick({requestId:true}).safeParse(await body(req)) : undefined;
      if (submit && !value?.success) return send({error:"批量补齐请求无效"},400);
      if (submit) finishMutation = await beginWorkbenchMutation();
      const run = await store.runActivity(id);
      if (!run) return send({error:"任务不存在"},404);
      if (submit && ["queued","running"].includes(run.status)) return send({error:"请等原任务交付后再补齐"},409);
      return send(await followUp.contactsInRun(id,await rawCardsFor(id) as FollowUpCard[],
        value?.data?.requestId),submit ? 202 : 200);
    }
    const supplement = /^\/api\/customers\/([a-zA-Z0-9_-]{1,128})\/follow-up$/.exec(url.pathname);
    if (supplement && (req.method === "GET" || req.method === "POST")) {
      const isSubmission = req.method === "POST";
      if (isSubmission && r !== "operator") return send({error:"只读账号不能启动二次背调"},403);
      const input = isSubmission ? followUpSubmission.safeParse(await body(req)) : undefined;
      if (isSubmission && !input?.success) return send({error:"二次背调请求无效"},400);
      const runId = input?.data?.runId ?? url.searchParams.get("runId") ?? undefined;
      if (runId && !z.uuid().safeParse(runId).success) return send({error:"原始任务编号无效"},400);
      if (isSubmission) finishMutation = await beginWorkbenchMutation();
      const card = (await rawCardsFor(runId, supplement[1]) as FollowUpCard[]).find(c => c.id === supplement[1]);
      if (!card) return send({error:"客户档案不存在"},404);
      if (!input?.success) return send(await followUp.status(card));
      const original = await store.runActivity(card.run_id);
      if (!original || ["queued","running"].includes(original.status)) return send({error:"请等原任务交付后再补查"},409);
      if (input.data.purpose === "full") return send({error:"该调查类型暂不可用"},503);
      if (input.data.purpose === "contacts")
        return send(await followUp.contactSingle(card,input.data.requestId,
          await rawCardsFor(runId ?? card.run_id) as FollowUpCard[]),202);
      return send(await followUp.submit(card,input.data.requestId),202);
    }
    if (url.pathname === "/api/export") {
      let cards: any[] = await cardsFor(
        url.searchParams.get("run") || undefined,
      );
      const q = url.searchParams.get("q")?.toLowerCase(),
        grade = url.searchParams.get("grade");
      cards = cards.filter(
        (c) =>
          (!q || JSON.stringify(c.dossier).toLowerCase().includes(q)) &&
          (!grade ||
            customerGrade(c.dossier) === grade ||
            (!remote && c.dossier.grade === grade)),
      );
      const lines = [
        [
          "公司",
          "国家",
          "城市",
          "官网",
          "业务",
          "开发价值",
          "等级",
          "体量",
          "活跃",
          "联系方式",
          "建议",
          "来源",
        ],
      ];
      for (const c of cards) {
        const d = disclosedDossier(c.dossier);
        lines.push([
          d.name,
          d.country,
          d.city,
          d.website,
          d.business,
          String(d.score ?? "待评估"),
          customerGrade(d),
          d.size,
          d.activity,
          d.contacts
            .map((x: any) => `${x.name} ${x.role}: ${x.channel}`)
            .join("; "),
          d.suggestion,
          d.facts.map((x: any) => x.sourceUrl).join("; "),
        ]);
      }
      res.writeHead(200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="customers.csv"',
      });
      return res.end(
        "\uFEFF" + lines.map((row) => row.map(csvCell).join(",")).join("\r\n"),
      );
    }
    const match = url.pathname.match(
      /^\/api\/runs\/([a-f0-9-]+)(?:\/(cancel|continue|excel))?$/,
    );
    if (match) {
      const after = url.searchParams.get("after");
      if (!match[2] && req.method === "GET" && after !== null) {
        if (!/^(?:0|[1-9]\d{0,18})$/.test(after) || BigInt(after) > 9223372036854775807n)
          return send({ error: "事件游标无效" }, 400);
        const run = await store.runActivity(match[1]);
        if (!run) return send({ error: "任务不存在" }, 404);
        if (after !== "0" && !(await store.hasRunEvent(run.id, after)))
          return send({ error: "事件游标不属于当前任务，请重新载入" }, 409);
        // A remote job remains active through research_finished and transfer.
        // Publication commits status, the finish event, cards and Excel together.
        if (!["queued", "running"].includes(run.status))
          return send({ run, cursor: after, events: [], final: true });
        const rows = await store.dashboardEvents(run.id, after);
        const batch = rows.slice(0, 200);
        const companyIds = new Set<string>();
        if (!remote)
          for (const event of batch) {
            const payload = event.payload as { companyId?: unknown } | null;
            if (event.kind === "customer" && typeof payload?.companyId === "string")
              companyIds.add(payload.companyId);
          }
        return send({
          run,
          cursor: batch.at(-1)?.cursor ?? after,
          events: batch.map(({ cursor, ...event }) => event),
          ...(companyIds.size ? { cards: await store.cards(run.id, [...companyIds]) } : {}),
          ...(rows.length > batch.length ? { more: true } : {}),
        });
      }
      const continuation = match[2] === "continue" && req.method === "POST" ? await body(req) : undefined;
      if (req.method === "POST" && ["continue", "cancel"].includes(match[2]))
        finishMutation = await beginWorkbenchMutation();
      const run = await store.run(match[1]);
      if (!run) return send({ error: "任务不存在" }, 404);
      if (match[2] === "excel" && req.method === "GET") {
        const original = url.searchParams.get("original") === "1";
        if (["queued", "running"].includes(run.status) || !(await remote?.excelReady(run.id)))
          return send({ error: "本轮 Excel 尚未就绪" }, 404);
        const artifact = original ? await remote?.result(run.id) : undefined;
        if (original && !artifact?.excel)
          return send({ error: "原始 Excel 附件不存在" }, 404);
        const workbook = artifact?.excel
          ? Buffer.from(artifact.excel, "base64")
          : await customerWorkbook(await cardsFor(run.id) as {id: string; dossier: Dossier}[],
            run.input.workflow === "customer-explore-pro");
        res.writeHead(200, {
          "Content-Type":
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": `attachment; filename="${original ? "original" : "customers"}-${run.id}.xlsx"`,
          "Content-Length": workbook.length,
          "Cache-Control": "private, no-store",
        });
        return res.end(workbook);
      }
      if (match[2] === "cancel" && req.method === "POST") {
        await db.query(
            `
            WITH changed AS (
              UPDATE runs SET cancel_requested=true,updated_at=now(),
                status=CASE WHEN status='queued' THEN 'cancelled' ELSE status END,
                stage=CASE WHEN status='queued' THEN 'cancelled' ELSE stage END,
                summary=CASE WHEN status='queued' THEN $2 ELSE summary END
              WHERE id=$1 AND status IN ('queued','running') RETURNING id,status,summary
            )
            INSERT INTO events(run_id,kind,message)
            SELECT id,'finish',summary FROM changed WHERE status='cancelled'
          `,
            [run.id, remote ? "用户取消待领取任务" : "用户取消，保留已有结果"],
        );
        return send({ ok: true });
      }
      if (match[2] === "continue" && req.method === "POST") {
        if (["queued", "running"].includes(run.status))
          return send({ error: "任务仍在运行" }, 409);
        const v = continuation;
        const allDone =
          run.checkpoint.discovery?.candidates?.length &&
          run.checkpoint.done?.length >=
            run.checkpoint.discovery.candidates.length;
        const keepContactCheckpoint = remote && run.input.mode === "discover_contacts" &&
          (await cardsFor(run.id) as { dossier: Dossier }[]).some(card => isRecoverableKeyContact(card.dossier));
        const nextInput = allDone && run.input.mode !== "contacts" && !keepContactCheckpoint
          ? {
              ...run.input,
              notes:
                run.input.notes +
                "\n继续尚未覆盖方向：" +
                (run.checkpoint.discovery.nextSteps || []).join("；"),
            }
          : run.input;
        const follow = await store.submitRun(v.key, nextInput, run.id);
        if (
          !remote &&
          follow.request_key === v.key &&
          follow.status === "queued" &&
          !allDone
        ) {
          await store.checkpoint(follow.id, run.checkpoint);
          await db.query(
            `INSERT INTO run_customers(run_id,company_id,version_id,relation) SELECT $1,company_id,version_id,'复用' FROM run_customers WHERE run_id=$2 ON CONFLICT DO NOTHING`,
            [follow.id, run.id],
          );
        }
        return send(follow, 201);
      }
      if (!match[2] && req.method === "GET") {
        const [cards, rows, excelReady] = await Promise.all([
          cardsFor(run.id),
          store.dashboardEvents(run.id),
          remote?.excelReady(run.id),
        ]);
        const events = rows.map(({ cursor, ...event }) => event);
        return send({
          run,
          cards,
          events,
          cursor: rows.at(-1)?.cursor ?? "0",
          progress: researchProgress(
            events as Parameters<typeof researchProgress>[0],
            cards as Parameters<typeof researchProgress>[1],
          ),
          excelReady: Boolean(excelReady),
        });
      }
    }
    send({ error: "接口不存在" }, 404);
  } catch (e) {
    send({ error: String(e).slice(0, 1200) }, 400);
  } finally {
    finishMutation?.();
  }
});
server.listen(port, host, () => console.log(`客户研究工作台 ${address}`));
async function shutdown() {
  clearInterval(interval);
  clearInterval(followUpInterval);
  clearInterval(auditRetentionInterval);
  followUp.stop();
  worker?.controller?.abort();
  server.close();
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
import { researchProgress } from "./research-progress";
