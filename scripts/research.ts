import "dotenv/config";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { migrate, openDB } from "../src/db";
import { renderResearchCards } from "../src/core-report";
import { inputSchema } from "../src/domain";
import { Store } from "../src/store";
import { Worker } from "../src/worker";

const [inputFile] = process.argv.slice(2);
if (!inputFile) throw Error("用法：npm run research -- data/任务条件.json");

const input = inputSchema.parse(JSON.parse(await readFile(inputFile, "utf8")));
const location = resolve(process.env.AGICO_CORE_DB || "data/core-library");
const db = await openDB(location);
try {
  await migrate(db);
  const store = new Store(db);
  const worker = new Worker(store, null, (message) => console.log(message));
  const task = await store.create(randomUUID(), input);
  console.log(`已提交 ${task.id} · ${input.country} · ${input.type}`);
  const cancel = () => worker.controller?.abort();
  process.once("SIGINT", cancel);
  try {
    await worker.tick(task.id);
  } finally {
    process.off("SIGINT", cancel);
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
  await Promise.all([
    writeFile(
      output,
      JSON.stringify({ run, cards, events, sources: sources.rows }, null, 2),
    ),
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
  await db.close();
}
