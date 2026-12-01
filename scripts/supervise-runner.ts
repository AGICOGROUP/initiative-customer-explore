import { execFile, fork, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { setTimeout as pause } from "node:timers/promises";
import {
  RUNNER_CHECK_MS,
  RunnerWatchdog,
  type RunnerProgress,
} from "../src/runner-watchdog";

const runner = fileURLToPath(new URL("./web-runner.ts", import.meta.url));
const args = process.argv.slice(2);
const once = args.includes("--once");
const stop = new AbortController();
const supervisorPort = process.env.AGICO_RUNNER_SUPERVISOR_LOCK_PORT;
const supervisorLock = supervisorPort ? createServer(socket => socket.destroy()) : undefined;
if (supervisorLock) {
  await new Promise<void>((resolve, reject) => {
    supervisorLock.once("error", reject);
    supervisorLock.listen({ host: "127.0.0.1", port: Number(supervisorPort), exclusive: true }, resolve);
  });
}
let stopChild: (() => void) | undefined;
function shutdown() {
  stop.abort();
  stopChild?.();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

function terminateTree(child: ChildProcess) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null)
    return;
  if (process.platform === "win32") {
    execFile(
      "taskkill.exe",
      ["/PID", String(child.pid), "/T", "/F"],
      { windowsHide: true },
      (error) => {
        if (error && child.exitCode === null && child.signalCode === null)
          child.kill();
      },
    );
  } else {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH")
        child.kill("SIGKILL");
    }
  }
}

let recovery = "";
console.log("执行器监控已启动 · 每 10 分钟检查一次任务进度");
while (!stop.signal.aborted) {
  const watchdog = new RunnerWatchdog();
  const child = fork(runner, args, {
    execArgv: ["--import", "tsx"],
    stdio: ["inherit", "inherit", "inherit", "ipc"],
    detached: process.platform !== "win32",
    windowsHide: true,
    env: { ...process.env, AGICO_RUNNER_RECOVERY: recovery },
  });
  let forceStop: ReturnType<typeof setTimeout> | undefined;
  stopChild = () => {
    if (forceStop) return;
    if (child.connected) child.send("stop", () => {});
    forceStop = setTimeout(() => terminateTree(child), 25_000);
  };
  child.on(
    "message",
    (data: { kind?: string; progress?: RunnerProgress | null }) => {
      if (data?.kind === "runner-progress")
        watchdog.observe(data.progress ?? null);
    },
  );
  const check = setInterval(() => {
    const task = watchdog.stalledTask();
    if (!task || forceStop) return;
    recovery = `任务 ${task} 的执行记录连续 10 分钟没有更新`;
    console.warn(`[监控] ${recovery}，将从检查点恢复`);
    stopChild?.();
  }, RUNNER_CHECK_MS);
  const code = await new Promise<number | null>((resolve) => {
    child.once("exit", resolve);
    child.once("error", (error) => {
      console.error(`执行器启动失败：${error.message}`);
      resolve(1);
    });
  });
  clearInterval(check);
  clearTimeout(forceStop);
  const recovered = Boolean(forceStop);
  stopChild = undefined;

  if (stop.signal.aborted) break;
  if (once && code === 0 && !recovered) break;
  if (!recovered) recovery = `执行器意外退出（状态 ${code ?? "中断"}）`;
  console.warn(`[监控] ${recovery}，5 秒后重新启动`);
  await pause(5000, undefined, { signal: stop.signal }).catch(() => {});
}
supervisorLock?.close();
