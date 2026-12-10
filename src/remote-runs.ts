import { createHash } from "node:crypto";
import { z } from "zod";
import type { DB } from "./db";
import { dossierSchema, type Dossier } from "./domain";
import { mergeCompanyChannelRepair, type CompanyChannelRepair } from "./company-channel-repair";

const ownership = {
  owner: z.string().min(1).max(100),
  attempt: z.number().int().positive(),
};
export const remoteEvent = z.object({
  ...ownership,
  seq: z.number().int().positive(),
  kind: z.string().min(1).max(50),
  message: z.string().max(1500),
  payload: z.unknown(),
});
const cardSchema = z.object({
  id: z.uuid(),
  dossier: dossierSchema.passthrough(),
  relation: z.string(),
  created_at: z.string(),
  run_id: z.uuid(),
  profile: z.unknown(),
});
export const remoteResult = z.object({
  ...ownership,
  status: z.enum(["completed", "partial", "failed", "cancelled"]),
  summary: z.string().max(6000),
  cards: z.array(cardSchema).max(267),
  excel: z.string().max(7_000_000),
  sha256: z.string().regex(/^([a-f0-9]{64})?$/),
});

export class RemoteRuns {
  private claiming: Promise<unknown> = Promise.resolve();
  constructor(private db: DB) {}

  async migrate() {
    await this.db.query(`CREATE TABLE IF NOT EXISTS remote_runs(
      run_id text PRIMARY KEY REFERENCES runs(id), owner text NOT NULL, attempt integer NOT NULL,
      lease_until timestamptz NOT NULL, last_seq integer NOT NULL DEFAULT 0,
      result jsonb, result_digest text
    )`);
    await this.db.query("ALTER TABLE remote_runs ADD COLUMN IF NOT EXISTS company_channel_repairs jsonb NOT NULL DEFAULT '{}'");
    await this.db.query(`CREATE TABLE IF NOT EXISTS remote_runners(
      owner text PRIMARY KEY, last_seen timestamptz NOT NULL
    )`);
  }

  claim(owner: string) {
    const next = this.claiming.then(() => this.claimNext(owner));
    this.claiming = next.catch(() => {});
    return next;
  }

  private async claimNext(owner: string) {
    await this.db.query(
      `INSERT INTO remote_runners VALUES($1, now())
      ON CONFLICT(owner) DO UPDATE SET last_seen=now()`,
      [owner],
    );
    const current = await this.db.query<any>(
      `
      UPDATE remote_runs q SET lease_until=now()+interval '45 seconds'
      FROM runs r WHERE r.id=q.run_id AND q.owner=$1 AND q.result_digest IS NULL
      AND r.status='running' RETURNING r.id,r.input,q.attempt,q.last_seq,r.cancel_requested,r.resume_count,r.parent_id
    `,
      [owner],
    );
    if (current.rows.length) return current.rows[0];

    const next = await this.db.query<any>(
      `
      WITH candidate AS (
        SELECT r.id,r.status,r.resume_count,COALESCE(q.last_seq,0) AS previous_seq
        FROM runs r LEFT JOIN remote_runs q ON q.run_id=r.id
        WHERE (r.status='queued' AND (q.run_id IS NULL OR q.result_digest IS NULL AND r.resume_count>0))
          OR (r.status='running' AND q.result_digest IS NULL AND q.lease_until<now())
        ORDER BY CASE WHEN r.status='running' THEN 0 ELSE 1 END,r.created_at LIMIT 1
        FOR UPDATE OF r SKIP LOCKED
      ), claimed AS (
        INSERT INTO remote_runs(run_id,owner,attempt,lease_until,last_seq)
        SELECT id,$1,1,now()+interval '45 seconds',
          CASE WHEN resume_count>0 THEN previous_seq ELSE 0 END FROM candidate
        ON CONFLICT(run_id) DO UPDATE SET owner=EXCLUDED.owner,
          attempt=remote_runs.attempt+1,lease_until=EXCLUDED.lease_until,last_seq=EXCLUDED.last_seq
        WHERE remote_runs.result_digest IS NULL AND (remote_runs.lease_until<now()
          OR EXISTS(SELECT 1 FROM candidate WHERE status='queued' AND resume_count>0))
        RETURNING run_id,attempt,last_seq
      )
      UPDATE runs r SET status='running',stage='已领取',updated_at=now()
      FROM claimed c WHERE r.id=c.run_id
      RETURNING r.id,r.input,c.attempt,c.last_seq,r.cancel_requested,r.resume_count,r.parent_id
    `,
      [owner],
    );
    return next.rows[0] || null;
  }

  async online() {
    const seen = await this.db.query<{ online: boolean }>(
      "SELECT EXISTS(SELECT 1 FROM remote_runners WHERE last_seen > now()-interval '45 seconds') AS online",
    );
    return seen.rows[0].online;
  }

  async event(id: string, value: z.infer<typeof remoteEvent>) {
    const { owner, attempt, seq, kind, message, payload } = value;
    const result = await this.db.query(
      `
      WITH accepted AS (
        UPDATE remote_runs SET last_seq=$4,lease_until=now()+interval '45 seconds'
        WHERE run_id=$1 AND owner=$2 AND attempt=$3 AND last_seq=$4-1 AND result_digest IS NULL
          AND EXISTS(SELECT 1 FROM runs WHERE id=$1 AND status='running')
        RETURNING run_id
      ), recorded AS (
        INSERT INTO events(run_id,kind,message,payload) SELECT run_id,$5,$6,$7::jsonb FROM accepted
        RETURNING run_id
      )
      UPDATE runs SET updated_at=now(),stage=CASE
        WHEN $5='codex' THEN 'Codex 调查中'
        WHEN $5='transfer' THEN '回传中'
        WHEN $5='stage' AND stage<>'已领取' THEN $6 ELSE stage END
      WHERE id IN (SELECT run_id FROM recorded) RETURNING id
    `,
      [id, owner, attempt, seq, kind, message, JSON.stringify(payload ?? null)],
    );
    if (result.rows.length) return true;
    const old = await this.db.query(
      "SELECT run_id FROM remote_runs WHERE run_id=$1 AND owner=$2 AND attempt=$3 AND last_seq >= $4",
      [id, owner, attempt, seq],
    );
    return old.rows.length > 0;
  }

  async publish(id: string, value: z.infer<typeof remoteResult>) {
    const { owner, attempt, ...result } = value;
    const excel = Buffer.from(result.excel, "base64");
    if (result.excel) {
      if (
        excel.toString("base64") !== result.excel ||
        excel.length > 5_000_000 ||
        excel.subarray(0, 4).toString("hex") !== "504b0304" ||
        createHash("sha256").update(excel).digest("hex") !== result.sha256
      )
        throw Error("Excel 文件摘要或大小无效");
    } else if (
      result.sha256 ||
      result.cards.length ||
      !["failed", "cancelled"].includes(result.status)
    ) {
      throw Error("缺少本轮 Excel");
    }
    if (result.cards.some((card) => card.run_id !== id))
      throw Error("客户快照与任务编号不一致");

    const serialized = JSON.stringify(result);
    const digest = createHash("sha256").update(serialized).digest("hex");
    const written = await this.db.query(
      `
      WITH published AS (
        UPDATE remote_runs SET result=$4::jsonb,result_digest=$5
        WHERE run_id=$1 AND owner=$2 AND attempt=$3 AND result_digest IS NULL
          AND EXISTS(SELECT 1 FROM runs WHERE id=$1 AND status='running') RETURNING run_id
      ), finished AS (
        INSERT INTO events(run_id,kind,message) SELECT run_id,'finish',$7 FROM published RETURNING run_id
      )
      UPDATE runs SET status=$6,stage=$6,summary=$7,updated_at=now()
      WHERE id IN (SELECT run_id FROM finished) RETURNING id
    `,
      [id, owner, attempt, serialized, digest, result.status, result.summary],
    );
    if (written.rows.length) return true;
    const previous = await this.db.query(
      "SELECT run_id FROM remote_runs WHERE run_id=$1 AND owner=$2 AND attempt=$3 AND result_digest=$4",
      [id, owner, attempt, digest],
    );
    return previous.rows.length > 0;
  }

  async result(id: string) {
    return (
      await this.db.query<
        Pick<z.infer<typeof remoteResult>, "excel" | "sha256">
      >(
        "SELECT result->>'excel' AS excel,result->>'sha256' AS sha256 FROM remote_runs WHERE run_id=$1 AND result IS NOT NULL",
        [id],
      )
    ).rows[0];
  }
  async excelReady(id: string) {
    const result = await this.db.query(
      "SELECT 1 FROM remote_runs WHERE run_id=$1 AND COALESCE(result->>'excel','') <> ''",
      [id],
    );
    return result.rows.length > 0;
  }

  async cards(id?: string, companyId?: string) {
    return (
      await this.db.query<{card: {dossier: Dossier}; repair: CompanyChannelRepair | null}>(
        `
      SELECT DISTINCT ON (card->>'id') card, q.company_channel_repairs->(card->>'id') AS repair FROM remote_runs q JOIN runs r ON r.id=q.run_id
      CROSS JOIN LATERAL jsonb_array_elements(q.result->'cards') AS card
      WHERE ($1::text IS NULL OR q.run_id=$1) AND ($2::text IS NULL OR card->>'id'=$2)
      ORDER BY card->>'id',r.updated_at DESC
    `,
        [id ?? null, companyId ?? null],
      )
    ).rows.map(({card,repair})=>repair ? {...card,dossier:mergeCompanyChannelRepair(card.dossier,repair)} : card);
  }

  async stats(date: string) {
    return (
      await this.db.query(
        `
      WITH seen AS (
        SELECT card->>'id' AS company_id,card->>'relation' AS relation,
          (card->>'created_at')::timestamptz AS saved_at
        FROM remote_runs q JOIN runs r ON r.id=q.run_id
        CROSS JOIN LATERAL jsonb_array_elements(q.result->'cards') AS card
      )
      SELECT
        (SELECT count(DISTINCT company_id)::int FROM seen WHERE relation='新增' AND (saved_at AT TIME ZONE 'Asia/Shanghai')::date=$1::date) AS new_companies,
        (SELECT count(DISTINCT company_id)::int FROM seen WHERE (saved_at AT TIME ZONE 'Asia/Shanghai')::date=$1::date) AS researched,
        (SELECT count(*)::int FROM runs WHERE (created_at AT TIME ZONE 'Asia/Shanghai')::date=$1::date) AS tasks
    `,
        [date],
      )
    ).rows[0];
  }
}
