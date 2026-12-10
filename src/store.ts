import type { LoggedReportReview } from "./independent-report-review";
import { randomUUID, createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { archiveResearchCandidates, type DB } from "./db";
import { hostname, legalName, mergeDossiers, normalized, registration, sameEntity } from "./company-identity";
import {
  inputSchema,
  validateDossier,
  type Dossier,
  type ResearchSubmission,
  type ContactFollowup,
  type KeyContactFollowup,
  type KeyContactResearch,
  type ResearchInput,
} from "./domain";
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
import type { ConsolidationResult } from "./source-consolidation";
type StoredDossierCard = { id:string; run_id:string; dossier:Dossier };

export class Store {
  private pendingSubmissions = Promise.resolve();
  private pendingDossiers = Promise.resolve();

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
    company?: string,
  ) {
    const json = JSON.stringify(value, (_, v) =>
      typeof v === "string" ? cleanEventText(v) : v,
    );
    await this.db.query(
      `WITH archived AS (
        INSERT INTO research_submissions(run_id,candidate_name,submission) VALUES($1,$2,$3)
        ON CONFLICT(run_id,candidate_name) DO NOTHING RETURNING run_id
      )
      INSERT INTO events(run_id,kind,message,payload)
      SELECT run_id,'first_round_submitted',$4,$5 FROM archived WHERE $4::text IS NOT NULL`,
      [id, candidate, json, company ? cleanEventText(`${company} · 首轮调查已交卷`) : null,
        company ? JSON.stringify({company: cleanEventText(company), candidateKey: cleanEventText(candidate), data: null}) : null],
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
  async claimSourceConsolidation(id: string, candidate: string) {
    const result = await this.db.query(
      `UPDATE research_submissions SET source_consolidation='{"state":"attempted"}'::jsonb
       WHERE run_id=$1 AND candidate_name=$2 AND source_consolidation IS NULL RETURNING candidate_name`,
      [id, candidate]);
    return result.rows.length === 1;
  }

  async sourceConsolidation(id: string, candidate: string) {
    const result = await this.db.query<{source_consolidation: {
      state: "attempted" | "failed" | "submitted"; value?: ConsolidationResult | LoggedReportReview
    } | null}>(
      "SELECT source_consolidation FROM research_submissions WHERE run_id=$1 AND candidate_name=$2",
      [id,candidate],
    );
    return result.rows[0]?.source_consolidation;
  }

  async finishSourceConsolidation(id: string, candidate: string, value?: ConsolidationResult | LoggedReportReview) {
    await this.db.query(
      `UPDATE research_submissions SET source_consolidation=$3::jsonb
       WHERE run_id=$1 AND candidate_name=$2 AND source_consolidation->>'state'='attempted'`,
      [id, candidate, JSON.stringify(value ? { state: "submitted", value } : { state: "failed" })]);
  }

  async keyContactResearch(id: string, candidate: string) {
    const result = await this.db.query<{ key_contact_research: KeyContactResearch | null }>(
      "SELECT key_contact_research FROM research_submissions WHERE run_id=$1 AND candidate_name=$2",
      [id, candidate],
    );
    return result.rows[0]?.key_contact_research;
  }
  async claimKeyContactResearch(id: string, candidate: string, leaseMs: number) {
    const result = await this.db.query<{ token: string }>(
      `UPDATE research_submissions s SET key_contact_research =
         jsonb_build_object(
           'state','started','token',gen_random_uuid()::text,'generation',r.resume_count,
           'attempt',COALESCE((s.key_contact_research->>'attempt')::int,
             CASE WHEN s.key_contact_research IS NULL THEN 0 ELSE 1 END)+1,
           'leaseUntil', floor(extract(epoch FROM clock_timestamp())*1000)::bigint+$3::bigint)
         || CASE WHEN s.key_contact_research ? 'receipt' THEN
           jsonb_build_object('receipt',s.key_contact_research->'receipt') ELSE '{}'::jsonb END
       FROM runs r WHERE s.run_id=$1 AND s.candidate_name=$2 AND r.id=s.run_id
         AND r.status='running'
         AND (s.key_contact_research IS NULL OR (
           r.resume_count>COALESCE((s.key_contact_research->>'generation')::int,0)
           AND COALESCE((s.key_contact_research->>'attempt')::int,1)<2
           AND (
             s.key_contact_research->>'state'='failed'
             AND (s.key_contact_research->>'reason' IN ('interrupted','format_error','timed_out')
               OR s.key_contact_research->>'reason' IS NULL AND EXISTS (
                 SELECT 1 FROM events e WHERE e.run_id=s.run_id AND e.kind='key_contact_error'
                   AND e.payload->>'candidateKey'=s.candidate_name
                   AND e.payload#>>'{data,error}' LIKE '%"invalid_type"%'
                   AND e.payload#>>'{data,error}' LIKE '%"subject"%'))
             OR s.key_contact_research->>'state'='submitted'
               AND s.key_contact_research->>'interrupted'='true'
             OR s.key_contact_research->>'state'='started' AND (
               COALESCE((s.key_contact_research->>'leaseUntil')::bigint,0)
                 <=floor(extract(epoch FROM clock_timestamp())*1000)::bigint
               OR EXISTS (SELECT 1 FROM runs parent WHERE parent.id=r.parent_id
                 AND parent.status IN ('partial','failed','cancelled'))))))
       RETURNING s.key_contact_research->>'token' AS token`,
      [id, candidate, Math.max(1, Math.floor(leaseMs))],
    );
    return result.rows[0]?.token;
  }
  async finishKeyContactResearch(id: string, candidate: string, token: string, receipt?: KeyContactFollowup,
    interrupted = false, reason?: import("./domain").SpecialistState) {
    const value = receipt ? { state: "submitted", receipt, interrupted } : { state: "failed", reason };
    const result = await this.db.query(
      `UPDATE research_submissions SET key_contact_research =
         (key_contact_research - 'token' - 'leaseUntil') || $4::jsonb
       WHERE run_id=$1 AND candidate_name=$2 AND key_contact_research->>'state'='started'
         AND key_contact_research->>'token'=$3 RETURNING candidate_name`,
      [id, candidate, token, JSON.stringify(value, (_, v) => typeof v === "string" ? cleanEventText(v) : v)],
    );
    return result.rows.length === 1;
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
          isDeepStrictEqual(r.rows[0].input[k], (input as Record<string, unknown>)[k]),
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
  async ensureRun(id: string, input: ResearchInput, parentId?: string | null) {
    await this.db.query(
      `WITH parent AS (
        SELECT * FROM runs WHERE id=$4 AND input=$3::jsonb AND status IN ('partial','failed','cancelled')
      ), created AS (
        INSERT INTO runs(id,request_key,input,parent_id,checkpoint,resume_count)
        VALUES($1,$2,$3,$4,COALESCE((SELECT checkpoint FROM parent),'{}'::jsonb),
          COALESCE((SELECT resume_count + 1 FROM parent),0))
        ON CONFLICT(id) DO NOTHING RETURNING id
      ), copied_versions AS (
        INSERT INTO versions(id,company_id,run_id,dossier,created_at)
        SELECT gen_random_uuid()::text,v.company_id,c.id,v.dossier,v.created_at
        FROM parent p JOIN run_customers rc ON rc.run_id=p.id
        JOIN versions v ON v.id=rc.version_id CROSS JOIN created c RETURNING id,company_id,run_id
      ), copied_cards AS (
        INSERT INTO run_customers(run_id,company_id,version_id,relation)
        SELECT run_id,company_id,id,'复用' FROM copied_versions
      ), copied_receipts AS (
        INSERT INTO research_submissions(run_id,candidate_name,submission,received_at,contact_followup,key_contact_research,source_consolidation)
        SELECT c.id,s.candidate_name,s.submission,s.received_at,s.contact_followup,s.key_contact_research,s.source_consolidation
        FROM parent p JOIN research_submissions s ON s.run_id=p.id CROSS JOIN created c
      ), copied_candidates AS (
        INSERT INTO research_candidates(run_id,name,website,reason,discovered_at)
        SELECT c.id,s.name,s.website,s.reason,s.discovered_at
        FROM parent p JOIN research_candidates s ON s.run_id=p.id CROSS JOIN created c
      )
      INSERT INTO events(run_id,kind,message,payload,created_at)
      SELECT c.id,e.kind,e.message,e.payload,e.created_at
      FROM parent p JOIN events e ON e.run_id=p.id CROSS JOIN created c
      WHERE e.kind IN ('codex','discovery_attempt_error','discovery_stopped','discovery','first_round_submitted',
        'source_review','source_review_error','excluded','customer','key_contact_error')
      ORDER BY e.id`,
      [id, `web:${id}`, JSON.stringify(input), parentId ?? null],
    );
  }
  async listRuns(summary = false) {
    return (
      await this.db.query(
        `SELECT ${summary ? "id,input,status,stage,created_at,updated_at,resume_count" : "*"} FROM runs ORDER BY created_at DESC LIMIT 100`,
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
          : `SELECT DISTINCT ON(c.id) c.id,v.dossier,v.created_at,v.run_id,'最新' AS relation,(SELECT input FROM runs WHERE id=v.run_id) AS profile FROM companies c JOIN versions v ON v.company_id=c.id WHERE ($1::text[] IS NULL OR c.id=ANY($1::text[])) ORDER BY c.id,v.created_at DESC`,
        runId ? (companyIds ? [runId, companyIds] : [runId]) : [companyIds ?? null],
      )
    ).rows;
  }
  save(id: string, value: unknown, enrichment = false, boundCompanyId?: string) {
    const write = this.pendingDossiers.then(() => this.saveDossier(id, value, enrichment, boundCompanyId));
    this.pendingDossiers = write.then(() => {}, () => {});
    return write;
  }
  private async saveDossier(id: string, value: unknown, enrichment: boolean, boundCompanyId?: string) {
    let d = validateDossier(value);
    const registrationKey = registration(d);
    let key = createHash("sha256")
      .update(
        `${region(d.country)}|${registrationKey || [legalName(d.name), normalized(d.city) || hostname(d.website)].join("|")}`,
      )
      .digest("hex");
    let same: StoredDossierCard | undefined;
    if (boundCompanyId) {
      const bound = (await this.cards(id,[boundCompanyId]))[0] as StoredDossierCard | undefined;
      if (!bound || legalName(bound.dossier.name) !== legalName(d.name) || region(bound.dossier.country) !== region(d.country) ||
          (registrationKey && registration(bound.dossier) && registrationKey !== registration(bound.dossier)))
        throw Error("已知企业编号与当前档案不一致");
      same = bound;
    } else {
      const existing=await this.cards() as StoredDossierCard[];
      const matches=existing.filter(c=>region(c.dossier.country)===region(d.country) && sameEntity(c.dossier,d));
      const registered=registrationKey && matches.filter(c=>registration(c.dossier)===registrationKey);
      same=registered && registered.length===1 ? registered[0] : matches.length===1 ? matches[0] : undefined;
    }
    if (same) {
      const found = await this.db.query<any>(
        "SELECT identity_key FROM companies WHERE id=$1",
        [same.id],
      );
      key = found.rows[0].identity_key;
      if (same.run_id === id) d = validateDossier(mergeDossiers(same.dossier, d));
    }
    const company = randomUUID(),
      version = randomUUID();
    const result = await this.db.query<any>(
      `WITH c AS (INSERT INTO companies(id,identity_key,name) VALUES($1,$2,$3) ON CONFLICT(identity_key) DO UPDATE SET updated_at=now() RETURNING id), v AS (INSERT INTO versions(id,company_id,run_id,dossier) SELECT $4,c.id,$5,$6 FROM c ON CONFLICT(company_id,run_id) DO UPDATE SET dossier=EXCLUDED.dossier RETURNING id,company_id), r AS (INSERT INTO run_customers(run_id,company_id,version_id,relation) SELECT $5,v.company_id,v.id,CASE WHEN v.company_id=$1 THEN '新增' ELSE '更新' END FROM v ON CONFLICT(run_id,company_id) DO UPDATE SET version_id=EXCLUDED.version_id RETURNING *) SELECT * FROM r`,
      [company, key, d.name, version, id, JSON.stringify(d)],
    );
    await this.event(id, enrichment ? "customer_enriched" : "customer",
      `${enrichment ? "更新客户负责人资料" : "保存客户"}：${d.name}`, {
      companyId: result.rows[0].company_id,
      depth: d.depth,
      merged: Boolean(same?.run_id === id),
    });
    return { ...result.rows[0], dossier:d } as { company_id:string; dossier:Dossier };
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
