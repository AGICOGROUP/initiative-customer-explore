import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { migrateTaskAudit, pruneTaskAudit } from "./task-audit";

export interface DB {
  query<T = Record<string, unknown>>(
    sql: string,
    args?: unknown[],
  ): Promise<{ rows: T[] }>;
  close(): Promise<void>;
  transaction?<T>(work: (db: Pick<DB, "query">) => Promise<T>): Promise<T>;
}
export async function openDB(
  location = process.env.DATABASE_URL || path.resolve("data/postgres"),
): Promise<DB> {
  if (location.startsWith("postgres")) {
    const client = new pg.Client({ connectionString: location });
    await client.connect();
    const lock = await client.query(
      "SELECT pg_try_advisory_lock(81023101) AS acquired",
    );
    if (!lock.rows[0].acquired) {
      await client.end();
      throw Error("数据库已有工作台进程运行，请勿重复启动");
    }
    return {
      query: async (sql, args) => (await client.query(sql, args)) as never,
      close: () => client.end(),
    };
  }
  if (location !== ":memory:") await mkdir(location, { recursive: true });
  const db = new PGlite(location === ":memory:" ? undefined : location);
  await db.waitReady;
  return {
    query: async (sql, args) => db.query(sql, args) as never,
    close: () => db.close(),
    transaction: (work) => db.transaction((tx) => work({
      query: async (sql, args) => tx.query(sql, args) as never,
    })),
  };
}
export async function migrate(db: DB) {
  const sql = [
    `CREATE TABLE IF NOT EXISTS runs(id text PRIMARY KEY, request_key text UNIQUE NOT NULL, input jsonb NOT NULL, status text NOT NULL DEFAULT 'queued', stage text NOT NULL DEFAULT '排队', summary text NOT NULL DEFAULT '', checkpoint jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), parent_id text, cancel_requested boolean NOT NULL DEFAULT false)`,
    `CREATE TABLE IF NOT EXISTS pro_batch_receipts(run_id text NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      batch integer NOT NULL, envelope jsonb NOT NULL, companies jsonb, original_sha256 text NOT NULL, PRIMARY KEY(run_id,batch))`,
    `ALTER TABLE pro_batch_receipts ADD COLUMN IF NOT EXISTS raw_response text,
      ADD COLUMN IF NOT EXISTS raw_redacted boolean, ADD COLUMN IF NOT EXISTS verification jsonb NOT NULL DEFAULT '{}'`,
    `CREATE TABLE IF NOT EXISTS events(id bigserial PRIMARY KEY, run_id text REFERENCES runs(id), kind text NOT NULL, message text NOT NULL, payload jsonb, created_at timestamptz NOT NULL DEFAULT now())`,
    `CREATE TABLE IF NOT EXISTS companies(id text PRIMARY KEY, identity_key text NOT NULL UNIQUE, name text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now())`,
    `CREATE TABLE IF NOT EXISTS versions(id text PRIMARY KEY, company_id text NOT NULL REFERENCES companies(id), run_id text NOT NULL REFERENCES runs(id), dossier jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(company_id,run_id))`,
    `CREATE TABLE IF NOT EXISTS run_customers(run_id text REFERENCES runs(id),company_id text REFERENCES companies(id),version_id text REFERENCES versions(id), relation text NOT NULL, PRIMARY KEY(run_id,company_id))`,
    `CREATE TABLE IF NOT EXISTS sources(id text PRIMARY KEY,run_id text REFERENCES runs(id),url text NOT NULL,title text,excerpt text,hash text,status text NOT NULL,fetched_at timestamptz NOT NULL DEFAULT now())`,
    `CREATE TABLE IF NOT EXISTS search_scopes(id text PRIMARY KEY, input jsonb NOT NULL, discovery jsonb NOT NULL, last_run_id text REFERENCES runs(id), updated_at timestamptz NOT NULL DEFAULT now())`,
    `CREATE INDEX IF NOT EXISTS events_run ON events(run_id,id)`,
    `CREATE TABLE IF NOT EXISTS research_candidates(
      run_id text NOT NULL REFERENCES runs(id), name text NOT NULL,
      website text NOT NULL DEFAULT '', reason text NOT NULL DEFAULT '',
      discovered_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(run_id,name)
    )`,
    `CREATE TABLE IF NOT EXISTS research_submissions(
      run_id text NOT NULL REFERENCES runs(id), candidate_name text NOT NULL,
      submission jsonb NOT NULL, received_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(run_id,candidate_name)
    )`,
    "ALTER TABLE research_submissions ADD COLUMN IF NOT EXISTS contact_followup jsonb",
    "ALTER TABLE research_submissions ADD COLUMN IF NOT EXISTS key_contact_research jsonb",
    "ALTER TABLE research_submissions ADD COLUMN IF NOT EXISTS source_consolidation jsonb",
    "ALTER TABLE runs ADD COLUMN IF NOT EXISTS resume_count integer NOT NULL DEFAULT 0",
    "CREATE TABLE IF NOT EXISTS company_followups(revision bigserial UNIQUE NOT NULL, id text PRIMARY KEY, run_id text NOT NULL REFERENCES runs(id) ON DELETE CASCADE, company_id text NOT NULL, request_id text NOT NULL, base_hash text NOT NULL, status text NOT NULL DEFAULT 'queued', started_at timestamptz, finished_at timestamptz, error text, accepted jsonb NOT NULL DEFAULT '[]', changed_fields jsonb NOT NULL DEFAULT '[]', audit jsonb, UNIQUE(run_id,company_id,request_id))",
    "ALTER TABLE company_followups ADD COLUMN IF NOT EXISTS contact_progress jsonb",
    "ALTER TABLE company_followups ADD COLUMN IF NOT EXISTS purpose text NOT NULL DEFAULT 'full'",
    "CREATE TABLE IF NOT EXISTS company_contact_batches(id text NOT NULL,run_id text NOT NULL REFERENCES runs(id) ON DELETE CASCADE,request_id text NOT NULL,job_ids jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(run_id,request_id))",
    "ALTER TABLE company_contact_batches ADD COLUMN IF NOT EXISTS accepted_before jsonb NOT NULL DEFAULT '{}'",
    "CREATE UNIQUE INDEX IF NOT EXISTS company_followup_company_active ON company_followups(company_id) WHERE status IN ('queued','running')",
    "CREATE INDEX IF NOT EXISTS company_followup_company_lookup ON company_followups(company_id,revision)",
    "CREATE TABLE IF NOT EXISTS company_followup_requests(run_id text NOT NULL,company_id text NOT NULL,request_id text NOT NULL,job_id text NOT NULL REFERENCES company_followups(id) ON DELETE CASCADE, PRIMARY KEY(run_id,company_id,request_id))",
  ];
  for (const s of sql) await db.query(s);
  await migrateTaskAudit(db);
  await pruneTaskAudit(db);
  await archiveResearchCandidates(db);
}

export async function archiveResearchCandidates(db: DB, runId?: string) {
  await db.query(
    `INSERT INTO research_candidates(run_id,name,website,reason,discovered_at)
     SELECT r.id, btrim(c->>'name') || CASE WHEN btrim(COALESCE(c->>'location','')) <> ''
       THEN ' @ ' || btrim(c->>'location') ELSE '' END,
       COALESCE(c->>'website',''), COALESCE(c->>'reason',''), r.updated_at
     FROM runs r CROSS JOIN LATERAL jsonb_array_elements(
       CASE WHEN jsonb_typeof(r.checkpoint->'discovery'->'candidates')='array'
            THEN r.checkpoint->'discovery'->'candidates' ELSE '[]'::jsonb END
     ) c
     WHERE ($1::text IS NULL OR r.id=$1) AND btrim(c->>'name')<>''
     ON CONFLICT(run_id,name) DO NOTHING`,
    [runId ?? null],
  );
}
