import "dotenv/config";
import http from "node:http";
import next from "next";
import { randomBytes, createHmac, timingSafeEqual } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { openDB, migrate } from "./db";
import { Store } from "./store";
import { Worker } from "./worker";
import { csvCell } from "./domain";

const port = Number(process.env.PORT || 3100);
const db = await openDB();
await migrate(db);
const store = new Store(db);
const worker = new Worker(store);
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
async function body(req: http.IncomingMessage) {
  let raw = "";
  for await (const part of req) {
    raw += part;
    if (raw.length > 20000) throw Error("请求过大");
  }
  return JSON.parse(raw || "{}");
}
const app = next({
  dev: !process.argv.includes("--production"),
  port,
  hostname: "127.0.0.1",
});
await app.prepare();
const handle = app.getRequestHandler();
// 本地模式只有本进程拥有嵌入式数据库；恢复保留的步骤，不把中断报为成功。
await db.query(
  "UPDATE runs SET status='queued',stage='从检查点恢复' WHERE status='running'",
);
const interval = setInterval(
  () => worker.tick().catch((e) => console.error("worker:", String(e))),
  1500,
);
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://127.0.0.1:${port}`);
  if (!url.pathname.startsWith("/api/")) return handle(req, res);
  const send = (data: unknown, status = 200) => {
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify(data));
  };
  try {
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
    if (url.pathname === "/api/backup" && req.method === "POST") {
      await mkdir("backups", { recursive: true });
      const snapshot = await db.query<any>(
        `SELECT json_build_object('runs',(SELECT COALESCE(json_agg(t),'[]') FROM runs t),'companies',(SELECT COALESCE(json_agg(t),'[]') FROM companies t),'versions',(SELECT COALESCE(json_agg(t),'[]') FROM versions t),'run_customers',(SELECT COALESCE(json_agg(t),'[]') FROM run_customers t),'events',(SELECT COALESCE(json_agg(t),'[]') FROM events t),'sources',(SELECT COALESCE(json_agg(t),'[]') FROM sources t),'search_scopes',(SELECT COALESCE(json_agg(t),'[]') FROM search_scopes t)) AS tables`,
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
        database: process.env.DATABASE_URL
          ? "PostgreSQL"
          : "本地 PostgreSQL (PGlite)",
        engine: "Codex CLI · 真实网页搜索",
        outreach: false,
      });
    if (url.pathname === "/api/runs" && req.method === "GET")
      return send(await store.listRuns());
    if (url.pathname === "/api/runs" && req.method === "POST") {
      const v = await body(req);
      return send(await store.create(v.key, v.input), 201);
    }
    if (url.pathname === "/api/stats")
      return send(
        await store.stats(
          url.searchParams.get("date") ||
            new Date().toLocaleDateString("en-CA", {
              timeZone: "Asia/Shanghai",
            }),
        ),
      );
    if (url.pathname === "/api/customers") return send(await store.cards());
    if (url.pathname === "/api/export") {
      let cards: any[] = await store.cards(
        url.searchParams.get("run") || undefined,
      );
      const q = url.searchParams.get("q")?.toLowerCase(),
        grade = url.searchParams.get("grade");
      cards = cards.filter(
        (c) =>
          (!q || JSON.stringify(c.dossier).toLowerCase().includes(q)) &&
          (!grade || c.dossier.grade === grade),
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
        const d = c.dossier;
        lines.push([
          d.name,
          d.country,
          d.city,
          d.website,
          d.business,
          d.score ?? "待评估",
          d.grade,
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
      /^\/api\/runs\/([a-f0-9-]+)(?:\/(cancel|continue))?$/,
    );
    if (match) {
      const run = await store.run(match[1]);
      if (!run) return send({ error: "任务不存在" }, 404);
      if (match[2] === "cancel" && req.method === "POST") {
        if (["queued", "running"].includes(run.status)) {
          await db.query("UPDATE runs SET cancel_requested=true WHERE id=$1", [
            run.id,
          ]);
          if (run.status === "queued")
            await store.finish(run.id, "cancelled", "用户取消，保留已有结果");
        }
        return send({ ok: true });
      }
      if (match[2] === "continue" && req.method === "POST") {
        if (["queued", "running"].includes(run.status))
          return send({ error: "任务仍在运行" }, 409);
        const v = await body(req);
        const allDone =
          run.checkpoint.discovery?.candidates?.length &&
          run.checkpoint.done?.length >=
            run.checkpoint.discovery.candidates.length;
        const nextInput = allDone
          ? {
              ...run.input,
              notes:
                run.input.notes +
                "\n继续尚未覆盖方向：" +
                (run.checkpoint.discovery.nextSteps || []).join("；"),
            }
          : run.input;
        const follow = await store.create(v.key, nextInput, run.id);
        if (follow.status === "queued" && !allDone) {
          await store.checkpoint(follow.id, run.checkpoint);
          await db.query(
            `INSERT INTO run_customers(run_id,company_id,version_id,relation) SELECT $1,company_id,version_id,'复用' FROM run_customers WHERE run_id=$2 ON CONFLICT DO NOTHING`,
            [follow.id, run.id],
          );
        }
        return send(follow, 201);
      }
      if (!match[2] && req.method === "GET")
        return send({
          run,
          cards: await store.cards(run.id),
          events: await store.events(run.id),
        });
    }
    send({ error: "接口不存在" }, 404);
  } catch (e) {
    send({ error: String(e).slice(0, 1200) }, 400);
  }
});
server.listen(port, "127.0.0.1", () =>
  console.log(`客户研究工作台 http://127.0.0.1:${port}`),
);
async function shutdown() {
  clearInterval(interval);
  worker.controller?.abort();
  server.close();
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
