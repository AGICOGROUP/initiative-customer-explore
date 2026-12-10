import type { DB } from "./db";

export type RunnerEvent = { id: string; kind: string; message: string; payload: unknown };

/** Reconcile the remote run's acknowledged ordinal once, then use the local ordered event index. */
export async function runnerEventCursor(db: DB, runId: string, acknowledged: number): Promise<string> {
  if (!acknowledged) return "0";
  const {rows} = await db.query<{id:string}>(
    "SELECT e.id::text FROM events e WHERE run_id=$1 ORDER BY e.id OFFSET $2 LIMIT 1",
    [runId, acknowledged - 1],
  );
  if (!rows.length) throw Error("本地事件记录少于网站已确认的进度");
  return rows[0].id;
}

export async function runnerEventsAfter(db: DB, runId: string, cursor: string) {
  const {rows} = await db.query<RunnerEvent>(
    "SELECT e.id::text,kind,message,payload FROM events e WHERE run_id=$1 AND e.id > $2::bigint ORDER BY e.id",
    [runId,cursor],
  );
  return rows;
}
