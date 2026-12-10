import { runnerEventCursor, runnerEventsAfter } from "../src/runner-events";
import "dotenv/config";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { networkInterfaces } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { isDeepStrictEqual, promisify } from "node:util";
import { migrate, openDB } from "../src/db";
import { lockWorkbenchCore } from "../src/workbench-core-lock";
import { inputSchema, type ResearchInput } from "../src/domain";
import { remoteResult } from "../src/remote-runs";
import { Store } from "../src/store";
import { researchTimeoutMs, Worker } from "../src/worker";
import type { RunnerProgress } from "../src/runner-watchdog";
import { historicalResearchRun } from "../src/historical-research/version";

type Claim = {
  id: string;
  input: ResearchInput;
  attempt: number;
  last_seq: number;
  cancel_requested: boolean;
  parent_id?: string | null;
};
const site = new URL(process.env.AGICO_WEB_URL || "http://127.0.0.1:3100");
const token = process.env.AGICO_RUNNER_TOKEN || "";
if (token.length < 32) throw Error("AGICO_RUNNER_TOKEN 须至少 32 字符");
const sameMachine =
  site.hostname === "localhost" ||
  Object.values(networkInterfaces())
    .flat()
    .some((entry) => entry?.address === site.hostname);
if (site.protocol !== "https:" && !(site.protocol === "http:" && sameMachine))
  throw Error("公司站点的执行器地址须使用 HTTPS");
if (site.username || site.password) throw Error("请使用独立的执行器凭据");
const dataDir = resolve(process.env.AGICO_RUNNER_DIR || "data/web-runner");
const dbPath = resolve(process.env.AGICO_CORE_DB || "data/core-library");
const coreLockPort = Number(process.env.AGICO_WORKBENCH_CORE_LOCK_PORT || 0);
const once = process.argv.includes("--once");
const stop = new AbortController();
let recovery = process.env.AGICO_RUNNER_RECOVERY || "";
process.once("SIGINT", () => stop.abort());
process.once("SIGTERM", () => stop.abort());
if (process.send) {
  process.on("message", (message) => {
    if (message === "stop") stop.abort();
  });
  process.once("disconnect", () => stop.abort());
}
function reportProgress(progress: RunnerProgress | null) {
  if (process.connected)
    process.send?.({ kind: "runner-progress", progress }, () => {});
}

async function researchDeadline(folder: string, minutes: number) {
  const file = join(folder, "deadline");
  try {
    const deadline = Number(await readFile(file, "utf8"));
    if (!Number.isSafeInteger(deadline) || deadline <= 0)
      throw Error("任务时限记录无效");
    return deadline;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    const deadline = Date.now() + researchTimeoutMs(minutes);
    await writeFile(file + ".tmp", String(deadline), "utf8");
    await rename(file + ".tmp", file);
    return deadline;
  }
}

const lock = createServer((socket) => socket.destroy());
await new Promise<void>((resolve, reject) => {
  lock.once("error", reject);
  lock.listen(
    Number(process.env.AGICO_RUNNER_LOCK_PORT || 39115),
    "127.0.0.1",
    resolve,
  );
});

class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
async function request<T>(
  path: string,
  value: unknown,
  method = "POST",
): Promise<T> {
  const response = await fetch(new URL(path, site), {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(value),
    signal: AbortSignal.timeout(12000),
    redirect: "error",
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new RequestError(
      response.status,
      body?.error || `站点请求失败 ${response.status}`,
    );
  }
  return response.json() as Promise<T>;
}
const claim = (owner: string) =>
  request<{ task: Claim | null }>("/api/runner/claim", { owner });

async function runTask(owner: string, task: Claim) {
  const id = task.id;
  if (!/^[a-f0-9-]{36}$/.test(id)) throw Error("任务编号无效");
  const input = inputSchema.parse(task.input);
  const folder = join(dataDir, id);
  const db = await openDB(dbPath);
  let activeWorker: Worker | undefined;
  const onStop = () => activeWorker?.controller?.abort();
  stop.signal.addEventListener("abort", onStop);
  try {
    await migrate(db);
    const store = new Store(db);
    await store.ensureRun(id, input, task.parent_id);
    await mkdir(folder, { recursive: true });
    const local = await store.run(id);
    if (
      !isDeepStrictEqual(inputSchema.parse(local.input), input)
    )
      throw Error("本地任务条件与网站记录不一致");
    console.log(`[${id}] 已领取 · ${input.country} · ${input.type}`);

    const state = { seq: task.last_seq, cursor: undefined as string | undefined, error: undefined as unknown };
    let pumping: Promise<void> | undefined;
    let stopPump = false;
    function sync() {
      if (pumping || stopPump) return pumping;
      pumping = (async () => {
        try {
          state.cursor ??= await runnerEventCursor(db,id,state.seq);
          const events = await runnerEventsAfter(db,id,state.cursor);
          reportProgress({
            taskId: id,
            marker: `${state.seq + events.length}:${state.seq}`,
          });
          const { task: current } = await claim(owner);
          if (current?.id !== id || current.attempt !== task.attempt)
            throw new RequestError(409, "本轮任务的领取权已变更");
          if (current.cancel_requested)
            await db.query(
              "UPDATE runs SET cancel_requested=true WHERE id=$1",
              [id],
            );
          for (const event of events) {
            const serialized = JSON.stringify(event.payload ?? null);
            const payload =
              Buffer.byteLength(serialized) > 80_000
                ? { retainedLocally: true }
                : event.payload;
            await request(`/api/runner/runs/${id}/events`, {
              owner,
              attempt: task.attempt,
              seq: state.seq + 1,
              kind: event.kind === "finish" ? "research_finished" : event.kind,
              message: event.message.slice(0, 1500),
              payload,
            });
            state.seq++;
            state.cursor = event.id;
          }
          state.error = undefined;
        } catch (e) {
          state.error = e;
          if (e instanceof RequestError && e.status === 409)
            activeWorker?.controller?.abort();
          console.error(`[${id}] 同步暂缓：${String(e)}`);
        }
      })().finally(() => {
        pumping = undefined;
      });
      return pumping;
    }
    const timer = setInterval(() => void sync(), 3000);
    try {
      await sync();
      if (state.error instanceof RequestError && state.error.status === 409)
        throw state.error;
      if (["queued", "running"].includes(local.status)) {
        if ((await store.run(id)).cancel_requested)
          await store.finish(id, "cancelled", "任务已取消");
        else {
          if (stop.signal.aborted) return;
          if (
            local.status === "running" ||
            local.stage === "等待从检查点恢复"
          ) {
            await store.event(
              id,
              "recovery",
              recovery
                ? `${recovery}。继续原任务，保留已存档结果。`
                : "执行器已恢复，从原任务检查点继续。",
            );
            recovery = "";
          }
          const deadline = await researchDeadline(folder, input.minutes);
          await db.query("UPDATE runs SET status='queued' WHERE id=$1", [id]);
          activeWorker = new Worker(
            store,
            null,
            (message) => {
              console.log(`[${id}] ${message}`);
            },
            deadline,
          );
          await activeWorker.tick(id);
          activeWorker = undefined;
        }
      }
      if (
        stop.signal.aborted ||
        (state.error instanceof RequestError && state.error.status === 409)
      ) {
        // Worker keeps an interrupted run resumable. Finished, expired or
        // cancelled runs keep their local result for delivery on next claim.
        if (state.error) throw state.error;
        return;
      }

      const pending = join(folder, "delivery.json");
      let delivery: Omit<
        ReturnType<typeof remoteResult.parse>,
        "owner" | "attempt"
      >;
      try {
        const {
          owner: _owner,
          attempt: _attempt,
          ...saved
        } = remoteResult.parse({
          ...JSON.parse(await readFile(pending, "utf8")),
          owner,
          attempt: task.attempt,
        });
        delivery = saved;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        const run = await store.run(id);
        const cards = JSON.parse(
          JSON.stringify(await store.cards(id)),
        ) as ReturnType<typeof remoteResult.parse>["cards"];
        let excel = "";
        let sha256 = "";
        if (cards.length || ["completed", "partial"].includes(run.status)) {
          const snapshot = join(folder, "cards.json");
          const workbook = join(folder, "customers.xlsx");
          const events = (await db.query(
            "SELECT kind,message,payload FROM events WHERE run_id=$1 AND kind IN ('first_round_submitted','excluded') ORDER BY id",
            [id],
          )).rows;
          await writeFile(
            snapshot,
            JSON.stringify({ run: { id, input: run.input, updated_at: run.updated_at },
              cards, events, deliverySnapshot: true, coverageSummary: run.summary.split("覆盖：")[0]?.slice(0, 1600) }),
            "utf8",
          );
          await promisify(execFile)(
            process.env.PYTHON || "python",
            ["scripts/research-workbook.py", snapshot, workbook],
            { windowsHide: true, signal: stop.signal },
          );
          const bytes = await readFile(workbook);
          excel = bytes.toString("base64");
          sha256 = createHash("sha256").update(bytes).digest("hex");
        }
        const checked = remoteResult.parse({
          owner,
          attempt: task.attempt,
          status: run.status,
          summary: run.summary.slice(0, 6000),
          cards,
          excel,
          sha256,
        });
        const { owner: _owner, attempt: _attempt, ...saved } = checked;
        delivery = saved;
        await writeFile(pending + ".tmp", JSON.stringify(delivery), "utf8");
        await rename(pending + ".tmp", pending);
        await store.event(
          id,
          "transfer",
          excel
            ? "调查结果和 Excel 已在本地保存，正在回传"
            : "任务状态和执行记录已在本地保存，正在回传",
        );
      }
      clearInterval(timer);
      await pumping;
      await sync();
      if (state.error) throw state.error;
      await request(
        `/api/runner/runs/${id}/result`,
        { owner, attempt: task.attempt, ...delivery },
        "PUT",
      );
      console.log(
        `[${id}] 已回传 · ${delivery.status} · ${delivery.cards.length} 家`,
      );
    } finally {
      stopPump = true;
      clearInterval(timer);
      await pumping;
    }
  } finally {
    stop.signal.removeEventListener("abort", onStop);
    await db.close();
  }
}

try {
  await mkdir(dataDir, { recursive: true });
  const ownerFile = join(dataDir, "owner");
  let owner = await readFile(ownerFile, "utf8").catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return "";
  });
  if (!owner) {
    owner = randomUUID();
    await writeFile(ownerFile, owner, { flag: "wx" });
  }
  console.log(`执行器已启动 · ${site.origin} · ${dbPath}`);
  console.log(`调查执行版本 · ${historicalResearchRun}`);
  while (!stop.signal.aborted) {
    try {
      const { task } = await claim(owner);
      if (task) {
        reportProgress({ taskId: task.id, marker: "已领取" });
        try {
          const release = coreLockPort ? await lockWorkbenchCore(coreLockPort) : undefined;
          try {
            await runTask(owner, task);
          } finally {
            await release?.();
          }
        } finally {
          reportProgress(null);
        }
      }
      if (once && task) break;
    } catch (e) {
      console.error(String(e));
      if (once || (e instanceof RequestError && e.status === 401)) throw e;
    }
    await pause(5000, undefined, { signal: stop.signal }).catch(() => {});
  }
} finally {
  lock.close();
  if (process.connected) process.disconnect?.();
}
