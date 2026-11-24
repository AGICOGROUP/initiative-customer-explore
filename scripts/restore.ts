import "dotenv/config";
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { archiveResearchCandidates, openDB, migrate } from "../src/db";
const [file, destination] = process.argv.slice(2);
if (
  !file ||
  !destination ||
  destination.startsWith("postgres") ||
  destination.includes("data/postgres")
)
  throw Error(
    "用法：tsx scripts/restore.ts 备份.json.gz 全新隔离目录；禁止覆盖正式数据",
  );
const archive = JSON.parse(gunzipSync(await readFile(file)).toString());
if (archive.format !== 1) throw Error("不支持的备份版本");
const db = await openDB(destination);
await migrate(db);
try {
  if ((await db.query<any>("SELECT count(*)::int AS n FROM runs")).rows[0].n)
    throw Error("目标非空，拒绝覆盖");
  await db.query("BEGIN");
  for (const table of [
    "runs",
    "companies",
    "versions",
    "run_customers",
    "events",
    "sources",
    "search_scopes",
    "research_candidates",
  ]) {
    for (const row of archive.tables[table] || []) {
      const cols = Object.keys(row);
      if (cols.some((c) => !/^[a-z_]+$/.test(c))) throw Error("无效列");
      await db.query(
        `INSERT INTO ${table}(${cols.join(",")}) VALUES(${cols.map((_, i) => "$" + (i + 1)).join(",")})`,
        cols.map((c) =>
          row[c] !== null && typeof row[c] === "object"
            ? JSON.stringify(row[c])
            : row[c],
        ),
      );
    }
  }
  await archiveResearchCandidates(db);
  await db.query(
    "SELECT setval(pg_get_serial_sequence('events','id'),COALESCE((SELECT max(id) FROM events),1),true)",
  );
  await db.query("COMMIT");
  console.log("已恢复到隔离目录：" + destination);
} catch (e) {
  await db.query("ROLLBACK").catch(() => {});
  throw e;
} finally {
  await db.close();
}
