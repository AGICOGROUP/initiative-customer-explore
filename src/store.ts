import { randomUUID, createHash } from "node:crypto";
import { archiveResearchCandidates, type DB } from "./db";
import {
  inputSchema,
  validateDossier,
  type Dossier,
  type ResearchSubmission,
  type ContactFollowup,
} from "./domain";
const normalized = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
const regionAliases = new Map<string, string>();
for (let a = 65; a <= 90; a++)
  for (let b = 65; b <= 90; b++) {
    const code = String.fromCharCode(a, b);
    for (const lang of ["en", "zh"])
      try {
        regionAliases.set(
          normalized(
            new Intl.DisplayNames([lang], { type: "region" }).of(code) || code,
          ),
          code,
        );
      } catch {}
  }
const region = (s: string) => regionAliases.get(normalized(s)) || normalized(s);
const cleanEventText = (value: string) =>
  value.replaceAll("\0", "").toWellFormed();
const hostname = (s: string) => {
  try {
    return new URL(s).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
};
export class Store {
  private pendingSubmissions = Promise.resolve();

  constructor(public db: DB) {}
  async submission(id: string, candidate: string) {
    const result = await this.db.query<{ submission: ResearchSubmission }>(
      "SELECT submission FROM research_submissions WHERE run_id=$1 AND candidate_name=$2",
      [id, candidate],
    );
    return result.rows[0]?.submission;
  }
  async archiveSubmission(
    id: string,
    candidate: string,
    value: ResearchSubmission,
  ) {
    const json = JSON.stringify(value, (_, v) =>
      typeof v === "string" ? cleanEventText(v) : v,
    );
    await this.db.query(
      "INSERT INTO research_submissions(run_id,candidate_name,submission) VALUES($1,$2,$3) ON CONFLICT(run_id,candidate_name) DO NOTHING",
      [id, candidate, json],
    );
  }
  async contactFollowup(id: string, candidate: string) {
    const result = await this.db.query<{
      contact_followup: ContactFollowup | null;
    }>(
      "SELECT contact_followup FROM research_submissions WHERE run_id=$1 AND candidate_name=$2",
      [id, candidate],
    );
    return result.rows[0]?.contact_followup;
  }
  async archiveContactFollowup(
    id: string,
    candidate: string,
    value: ContactFollowup,
  ) {
    const json = JSON.stringify(value, (_, v) =>
      typeof v === "string" ? cleanEventText(v) : v,
    );
    await this.db.query(
      "UPDATE research_submissions SET contact_followup=$3 WHERE run_id=$1 AND candidate_name=$2 AND contact_followup IS NULL",
      [id, candidate, json],
    );
  }
  async event(
    id: string,
    kind: string,
    message: string,
    payload: unknown = null,
  ) {
    await this.db.query(
      "INSERT INTO events(run_id,kind,message,payload) VALUES($1,$2,$3,$4)",
      [
        id,
        kind,
        cleanEventText(message),
        JSON.stringify(payload, (_, value) =>
          typeof value === "string" ? cleanEventText(value) : value,
        ),
      ],
    );
  }
  async create(key: string, value: unknown, parent: string | null = null) {
    const input = inputSchema.parse(value);
    if (key.length < 8 || key.length > 100) throw Error("提交标识无效");
    const id = randomUUID();
    await this.db.query(
      "INSERT INTO runs(id,request_key,input,parent_id) VALUES($1,$2,$3,$4) ON CONFLICT(request_key) DO NOTHING",
      [id, key, JSON.stringify(input), parent],
    );
    const r = await this.db.query<any>(
      "SELECT * FROM runs WHERE request_key=$1",
      [key],
    );
    if (JSON.stringify(r.rows[0].input) !== JSON.stringify(input)) {
      const same = Object.keys(input).every(
        (k) =>
          JSON.stringify(r.rows[0].input[k]) ===
          JSON.stringify((input as any)[k]),
      );
      if (!same) throw Error("同一提交标识不能用于不同条件");
    }
    return r.rows[0];
  }
  submitRun(key: string, value: unknown, parentId: string | null = null) {
    if (typeof key !== "string" || key.length < 8 || key.length > 100)
      throw Error("提交标识无效");
    const submission = this.pendingSubmissions.then(async () => {
      const existing = await this.db.query<any>(
        `SELECT * FROM runs
         WHERE status IN ('queued','running')
         ORDER BY CASE WHEN status='running' THEN 0 ELSE 1 END, created_at
         LIMIT 1`,
      );
      return existing.rows[0] ?? this.create(key, value, parentId);
    });
    this.pendingSubmissions = submission.then(
      () => {},
      () => {},
    );
    return submission;
  }
  async listRuns(summary = false) {
    return (
      await this.db.query(
        `SELECT ${summary ? "id,input,status,stage,created_at,updated_at" : "*"} FROM runs ORDER BY created_at DESC LIMIT 100`,
      )
    ).rows;
  }
  async run(id: string) {
    return (await this.db.query<any>("SELECT * FROM runs WHERE id=$1", [id]))
      .rows[0];
  }
  async events(id: string) {
    return (
      await this.db.query("SELECT * FROM events WHERE run_id=$1 ORDER BY id", [
        id,
      ])
    ).rows;
  }
  async runActivity(id: string) {
    return (await this.db.query<{
      id: string;
      status: string;
      stage: string;
      updated_at: string;
      cancel_requested: boolean;
    }>("SELECT id,status,stage,updated_at,cancel_requested FROM runs WHERE id=$1", [id])).rows[0];
  }
  async hasRunEvent(id: string, cursor: string) {
    const result = await this.db.query(
      "SELECT 1 FROM events WHERE run_id=$1 AND id=$2::bigint",
      [id, cursor],
    );
    return result.rows.length > 0;
  }
  async dashboardEvents(id: string, after?: string) {
    return (await this.db.query<{
      id: number | string | bigint;
      cursor: string;
      run_id: string;
      kind: string;
      message: string;
      payload: unknown;
      created_at: string;
    }>(
      `SELECT id,id::text AS cursor,run_id,kind,message,payload,created_at
         FROM events WHERE run_id=$1 ${after === undefined ? "ORDER BY events.id" : "AND events.id>$2::bigint ORDER BY events.id LIMIT 201"}`,
      after === undefined ? [id] : [id, after],
    )).rows.map((event) => ({
      ...event,
      id:
        typeof event.id === "bigint" ||
        (typeof event.id === "number" && !Number.isSafeInteger(event.id))
          ? event.cursor
          : event.id,
    }));
  }
  async stage(id: string, stage: string) {
    await this.db.query(
      "UPDATE runs SET stage=$2,updated_at=now() WHERE id=$1",
      [id, stage],
    );
    await this.event(id, "stage", stage);
  }
  async finish(id: string, status: string, summary: string) {
    await this.db.query(
      `WITH finished AS (
        UPDATE runs SET status=$2,stage=$2,summary=$3,updated_at=now()
        WHERE id=$1 RETURNING id
      )
      INSERT INTO events(run_id,kind,message) SELECT id,'finish',$3 FROM finished`,
      [id, status, summary],
    );
  }
  async checkpoint(id: string, data: unknown) {
    await this.db.query(
      "UPDATE runs SET checkpoint=$2,updated_at=now() WHERE id=$1",
      [id, JSON.stringify(data)],
    );
    await archiveResearchCandidates(this.db, id);
  }
  async cards(runId?: string, companyIds?: string[]) {
    return (
      await this.db.query(
        runId
          ? `SELECT c.id,v.dossier,v.created_at,rc.relation,v.run_id,(SELECT input FROM runs WHERE id=v.run_id) AS profile FROM run_customers rc JOIN versions v ON v.id=rc.version_id JOIN companies c ON c.id=v.company_id WHERE rc.run_id=$1 ${companyIds ? "AND rc.company_id=ANY($2::text[])" : ""} ORDER BY v.created_at`
          : `SELECT DISTINCT ON(c.id) c.id,v.dossier,v.created_at,v.run_id,'最新' AS relation,(SELECT input FROM runs WHERE id=v.run_id) AS profile FROM companies c JOIN versions v ON v.company_id=c.id ORDER BY c.id,v.created_at DESC`,
        runId ? (companyIds ? [runId, companyIds] : [runId]) : [],
      )
    ).rows;
  }
  async save(id: string, value: unknown) {
    const d = validateDossier(value),
      domain = hostname(d.website);
    let key = createHash("sha256")
      .update(
        `${region(d.country)}|${normalized(d.name)}|${domain || normalized(d.city)}`,
      )
      .digest("hex");
    const existing: any[] = await this.cards();
    const names = [d.name, ...d.aliases].map(normalized);
    const matches = existing.filter(
      (c) =>
        region(c.dossier.country) === region(d.country) &&
        domain &&
        hostname(c.dossier.website) === domain &&
        [c.dossier.name, ...c.dossier.aliases]
          .map(normalized)
          .some((name: string) => names.includes(name)),
    );
    if (matches.length === 1) {
      const found = await this.db.query<any>(
        "SELECT identity_key FROM companies WHERE id=$1",
        [matches[0].id],
      );
      key = found.rows[0].identity_key;
    }
    // 同域不合并不同企业；保守名称+国家键，别名/同名冲突保留待复核。
    const company = randomUUID(),
      version = randomUUID();
    const result = await this.db.query<any>(
      `WITH c AS (INSERT INTO companies(id,identity_key,name) VALUES($1,$2,$3) ON CONFLICT(identity_key) DO UPDATE SET updated_at=now() RETURNING id), v AS (INSERT INTO versions(id,company_id,run_id,dossier) SELECT $4,c.id,$5,$6 FROM c ON CONFLICT(company_id,run_id) DO UPDATE SET dossier=EXCLUDED.dossier RETURNING id,company_id), r AS (INSERT INTO run_customers(run_id,company_id,version_id,relation) SELECT $5,v.company_id,v.id,CASE WHEN v.company_id=$1 THEN '新增' ELSE '更新' END FROM v ON CONFLICT(run_id,company_id) DO UPDATE SET version_id=EXCLUDED.version_id RETURNING *) SELECT * FROM r`,
      [company, key, d.name, version, id, JSON.stringify(d)],
    );
    await this.event(id, "customer", `保存客户：${d.name}`, {
      companyId: result.rows[0].company_id,
      depth: d.depth,
    });
    return result.rows[0];
  }
  async stats(date: string) {
    return (
      await this.db.query(
        `SELECT (SELECT count(*)::int FROM companies WHERE (created_at AT TIME ZONE 'Asia/Shanghai')::date=$1::date) AS new_companies,(SELECT count(DISTINCT company_id)::int FROM versions WHERE (created_at AT TIME ZONE 'Asia/Shanghai')::date=$1::date) AS researched,(SELECT count(*)::int FROM runs WHERE (created_at AT TIME ZONE 'Asia/Shanghai')::date=$1::date) AS tasks`,
        [date],
      )
    ).rows[0];
  }
}
