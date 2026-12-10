import { createHash, randomUUID } from "node:crypto";
import { access, mkdir, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { openDB, type DB } from "./db";
import { lockWorkbenchCore } from "./workbench-core-lock";

const compress = promisify(gzip);
// Explicit list in FK-safe delete order. Runner presence and credentials are
// operational configuration and live outside this list.
const researchTables = [
  "research_submissions", "research_candidates", "search_scopes", "sources",
  "events", "run_customers", "versions", "companies", "runs",
];
type Query = Pick<DB, "query">;
type Settings = { corePath: string; runnerDir: string; backupRoot: string; lockPort: number };

export class ResetConflict extends Error {}
export async function resetState(db: Query, includeFollowUps = true) {
  const { rows } = await db.query<{ id: string; status: string; updated_at: string }>(
    "SELECT id,status,updated_at::text FROM runs ORDER BY id",
  );
  const followups = includeFollowUps ? (await db.query<{id: string; status: string}>(
    "SELECT id,status FROM company_followups ORDER BY revision")).rows : [];
  return {
    count: rows.length,
    busy: [...rows, ...followups].some(({ status }) => status === "queued" || status === "running"),
    revision: createHash("sha256").update(JSON.stringify([rows, followups])).digest("hex"),
  };
}

async function backup(db: Query, tables: string[], file: string) {
  const snapshot: Record<string, unknown[]> = {};
  for (const table of tables) {
    const { rows } = await db.query<{ data: string }>(
      `SELECT row_to_json(t)::text AS data FROM ${table} t`,
    );
    snapshot[table] = rows.map(row => row.data);
  }
  // Keep rows as JSON text to preserve exact bigint fields across restore.
  const data = await compress(JSON.stringify({ format: "agico-reset-rows-v1", tables: snapshot }));
  await writeFile(file, data, { flag: "wx", flush: true });
}

export async function resetWorkbench(
  site: DB, settings: Settings, revision: string, moveCache = rename,
) {
  if (!site.transaction) throw Error("当前站点数据库不支持工作台清空");
  const release = await lockWorkbenchCore(settings.lockPort).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "EADDRINUSE")
      throw new ResetConflict("执行器仍在写入或正在清空，请稍后重试");
    throw error;
  });
  let backupId = "";
  const moved: { original: string; archived: string }[] = [];
  try {
    return await site.transaction(async siteTx => {
      const state = await resetState(siteTx);
      if (state.busy) throw new ResetConflict("有正在运行或排队的任务，请等任务结束");
      if (state.revision !== revision) throw new ResetConflict("任务列表已变化，请重新确认");
      await access(join(settings.corePath, "PG_VERSION"));
      const core = await openDB(settings.corePath);
      try {
        if (!core.transaction) throw Error("当前核心库不支持工作台清空");
        return await core.transaction(async coreTx => {
          if ((await resetState(coreTx, false)).busy)
            throw new ResetConflict("核心库仍有运行或排队的任务，请等任务结束");
          const entries = await readdir(settings.runnerDir, { withFileTypes: true });
          const folders = entries.filter(entry => entry.isDirectory() &&
            /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(entry.name));
          const id = `workbench-reset-${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID()}`;
          const snapshot = join(settings.backupRoot, id);
          const archive = join(snapshot, "runner-cache");
          await mkdir(archive, { recursive: true });
          backupId = id;
          const siteTables = ["company_contact_batches", "company_followup_requests", "company_followups", "remote_runs", ...researchTables];
          await backup(siteTx, siteTables, join(snapshot, "site.json.gz"));
          await backup(coreTx, researchTables, join(snapshot, "core.json.gz"));
          for (const folder of folders) {
            const original = join(settings.runnerDir, folder.name);
            const archived = join(archive, folder.name);
            await moveCache(original, archived);
            moved.push({ original, archived });
          }
          for (const table of siteTables) await siteTx.query(`DELETE FROM ${table}`);
          for (const table of researchTables) await coreTx.query(`DELETE FROM ${table}`);
          return { backupId: id, tasks: state.count };
        });
      } finally {
        await core.close();
      }
    });
  } catch (error) {
    if (backupId) {
      let recoveryNeeded = false;
      for (const { original, archived } of moved.reverse()) {
        try {
          await moveCache(archived, original);
        } catch (restoreError) {
          recoveryNeeded = true;
          console.error("工作台任务缓存未能恢复", archived, restoreError);
        }
      }
      console.error("工作台清空未完成", backupId, error);
      throw Error(recoveryNeeded
        ? `清空未完成，部分任务缓存需从备份恢复。备份 ${backupId}`
        : `清空未完成，请刷新核对记录。可检查备份 ${backupId}`);
    }
    throw error;
  } finally {
    await release();
  }
}
