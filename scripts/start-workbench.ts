import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { access, mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parse } from "dotenv";
import { desktopCoreLockPort } from "../src/workbench-core-lock";

const root = fileURLToPath(new URL("../", import.meta.url));
const resolveLocal = (path: string) => resolve(root, path);
const deployment = "data/web-demo-validation";
const logs = resolveLocal(`${deployment}/logs`);
const port = 3115;
const runnerPort = 39115;
const launchPort = 39116;
const supervisorPort = 39117;
const local = "127.0.0.1";

function listening(host: string, port: number) {
  return new Promise<boolean>((resolve, reject) => {
    const probe = createServer(socket => socket.destroy());
    probe.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE") resolve(true);
      else reject(error);
    });
    probe.listen({ host, port, exclusive: true }, () => probe.close(() => resolve(false)));
  });
}

async function healthy(origin: string, runner = false) {
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      const response = await fetch(origin + "/api/health", { signal: AbortSignal.timeout(1500) });
      if (response.ok) {
        const health = await response.json();
        if (health.status === "ok" && health.remote === true && health.latestTestOnly === false &&
            (!runner || health.runnerOnline === true && await listening(local, runnerPort))) return;
      }
    } catch {
      // A cold start may take a few seconds while Next.js opens the existing site.
    }
    await wait(500);
  }
  const problem = runner ? "工作台已响应，Codex 执行器心跳未就绪" : "工作台网站未响应";
  throw Error(`${problem}。请查看 ${logs} 中的日志后重试。`);
}

async function launch(name: string, args: string[], env: NodeJS.ProcessEnv) {
  const log = openSync(resolve(logs, name + ".log"), "a");
  try {
    const child = spawn(process.execPath, ["--import", "tsx", ...args], {
      cwd: root, env, detached: true, windowsHide: true, stdio: ["ignore", log, log],
    });
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    child.unref();
  } finally {
    closeSync(log);
  }
}

const lock = createServer(socket => socket.destroy());
try {
  await new Promise<void>((resolve, reject) => {
    lock.once("error", reject);
    lock.listen({ host: local, port: launchPort, exclusive: true }, resolve);
  });
  const config = await readFile(resolveLocal(".env")).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") throw Error("找不到项目配置文件 .env，请检查工作台安装目录。");
    throw error;
  });
  const host = parse(config).AGICO_LAN_HOST;
  if (!host || !/^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)[\d.]+$/.test(host))
    throw Error(".env 缺少工作台局域网地址 AGICO_LAN_HOST");
  await Promise.all([
    access(resolveLocal(".next/BUILD_ID")),
    access(resolveLocal(`${deployment}/site/PG_VERSION`)),
    access(resolveLocal("data/core-library/PG_VERSION")),
    access(resolveLocal(`${deployment}/runner/owner`)),
    // Keep using the existing site cookie secret.
    access(resolveLocal("data/session-secret")),
  ]);
  const token = (await readFile(resolveLocal(`${deployment}/runner-token`), "utf8")).trim();
  if (token.length < 32) throw Error("现有执行器凭据文件无效");
  const origin = `http://${host}:${port}`;
  const env = {
    ...process.env, PORT: String(port), AGICO_LAN_HOST: host, AGICO_WEB_MODE: "remote",
    AGICO_WEB_URL: origin, AGICO_RUNNER_TOKEN: token,
    AGICO_WORKBENCH_CORE_LOCK_PORT: String(desktopCoreLockPort),
    DATABASE_URL: resolveLocal(`${deployment}/site`),
    AGICO_CORE_DB: resolveLocal("data/core-library"), AGICO_RUNNER_DIR: resolveLocal(`${deployment}/runner`),
    AGICO_RUNNER_LOCK_PORT: String(runnerPort), AGICO_RUNNER_SUPERVISOR_LOCK_PORT: String(supervisorPort),
  };
  await mkdir(logs, { recursive: true });
  if (!(await listening(host, port))) await launch("web", ["src/server.ts", "--production"], env);
  await healthy(origin);
  if (!(await listening(local, supervisorPort)) && !(await listening(local, runnerPort)))
    await launch("runner", ["scripts/supervise-runner.ts"], env);
  await healthy(origin, true);
  console.log(process.argv.includes("--print-origin") ? origin : `工作台和执行器在线 · ${origin}`);
} catch (error) {
  if ((error as NodeJS.ErrnoException).code === "EADDRINUSE")
    console.error("已有工作台启动命令正在运行");
  else console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  lock.close();
}
