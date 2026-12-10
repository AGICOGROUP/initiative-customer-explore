import "dotenv/config";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { migrate, openDB } from "../src/db";
import { desktopCoreLockPort, lockWorkbenchCore } from "../src/workbench-core-lock";
import { displayedKeyContacts } from "../src/dossier-presentation";
import { disclosedDossier } from "../src/disclosures";
import { researchProgress } from "../src/research-progress";
import type { Dossier } from "../src/domain";
import { renderResearchCards } from "../src/core-report";
import { inputSchema } from "../src/domain";
import { defaultResearchWorkflow } from "../src/research-workflow";
import { Store } from "../src/store";
import { Worker } from "../src/worker";

const args = process.argv.slice(2);
if (args.includes("--customer-explore-plus"))
  throw Error("旧版 Plus 仅用于已保存任务，新的水泥任务请使用普通入口");
const [inputFile, parentId, extra] = args;
const resuming = inputFile === "--resume";
const exporting = inputFile === "--export";
const existingRun = resuming || exporting;
if (!inputFile || (existingRun ? (!parentId || extra) : Boolean(parentId)))
  throw Error("用法：npm run research -- data/任务条件.json 或 npm run research -- <--resume|--export> 任务ID");

const request = existingRun ? undefined : JSON.parse(await readFile(inputFile, "utf8"));
const parsedInput = existingRun ? undefined : inputSchema.parse({ ...request, mode: request?.mode ?? "discover_contacts" });
if (parsedInput?.workflow === "customer-explore-plus")
  throw Error("旧版 Plus 仅用于已保存任务，新的水泥任务请使用普通入口");
const requestedInput = parsedInput && defaultResearchWorkflow(parsedInput);
const location = resolve(process.env.AGICO_CORE_DB || "data/core-library");
const release = location === resolve("data/core-library") || process.env.AGICO_WORKBENCH_CORE_LOCK_PORT
  ? await lockWorkbenchCore(Number(process.env.AGICO_WORKBENCH_CORE_LOCK_PORT || desktopCoreLockPort))
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === "EADDRINUSE") throw Error("工作台正在使用核心库，请稍后重试");
        throw error;
      })
  : undefined;
const db = await openDB(location).catch(async error => {
  await release?.();
  throw error;
});
try {
  await migrate(db);
  const store = new Store(db);
  const worker = new Worker(store, null, (message) => console.log(message));
  const parent = existingRun ? await store.run(parentId) : undefined;
  if (existingRun && (!parent ||
      ["queued", "running"].includes(parent.status) || (resuming && parent.status === "completed")))
    throw Error("请在原数据库中选择状态符合要求的已保存任务");
  const input = requestedInput ?? inputSchema.parse(parent?.input);
  const id = randomUUID();
  if (resuming) await store.ensureRun(id, input, parentId);
  const task = exporting ? parent : resuming ? await store.run(id) : await store.create(id, input);
  if (!exporting) {
    console.log(`已提交 ${task.id} · ${input.country} · ${input.type}`);
    const cancel = () => worker.controller?.abort();
    process.once("SIGINT", cancel);
    try {
      await worker.tick(task.id);
    } finally {
      process.off("SIGINT", cancel);
    }
  }

  const run = await store.run(task.id);
  const [cards, events, sources] = await Promise.all([
    store.cards(task.id),
    store.events(task.id),
    db.query(
      "SELECT url,title,hash,status,fetched_at FROM sources WHERE run_id=$1 ORDER BY fetched_at,url",
      [task.id],
    ),
  ]);
  const folder = resolve("data/core-results");
  await mkdir(folder, { recursive: true });
  const output = join(folder, `${task.id}.json`);
  const report = join(folder, `${task.id}.md`);
  const plusOutput = input.workflow === "customer-explore-plus";
  const archive = plusOutput ? await db.query(
    `SELECT candidate_name, submission, contact_followup, key_contact_research, source_consolidation
     FROM research_submissions WHERE run_id=$1 ORDER BY candidate_name`, [task.id],
  ) : undefined;
  const workflow = plusOutput ? (() => {
    const dossiers = (cards as { dossier: Dossier }[]).filter(({ dossier }) => dossier.match === "matched");
    const stats = researchProgress(events as Parameters<typeof researchProgress>[0], cards as { dossier: Dossier }[]);
    const direct = dossiers.filter(({ dossier }) =>
      displayedKeyContacts(disclosedDossier(dossier)).some(person => person.channels.length)).length;
    return {
      schemaVersion: 1,
      researchReceipts: archive?.rows ?? [],
      metrics: { qualified: dossiers.length, firstSubmitted: stats.firstSubmitted ?? 0,
        secondCompleted: stats.secondCompleted ?? 0, qualifiedWithDirectContact: direct },
      coverageSummary: `合格公司 ${dossiers.length} 家 · 首轮背调交卷 ${stats.firstSubmitted ?? 0} 家 · 复核完成 ${stats.secondCompleted ?? 0} 家 · 有具名工作直联的合格公司 ${direct} 家`,
    };
  })() : undefined;
  if (workflow) console.log(workflow.coverageSummary);
  await Promise.all([
    writeFile(
      `${output}.tmp`,
      JSON.stringify({ ...workflow, run, cards, events, sources: sources.rows }, null, 2),
    ).then(() => rename(`${output}.tmp`, output)),
    writeFile(
      report,
      renderResearchCards(task.id, input.country, run.summary, cards),
    ),
  ]);
  execFileSync(process.env.PYTHON || "python", ["scripts/research-workbook.py", output], { stdio: "inherit" });
  console.log(`${run.status} · ${run.summary}\n${output.replace(/\.json$/, ".xlsx")}\n${report}\n${output}`);
  if (run.status === "failed" || run.status === "cancelled")
    process.exitCode = 1;
} finally {
  try { await db.close(); } finally { await release?.(); }
}
