import type { DB } from "./db";

export const taskAuditDays = 15;

export async function migrateTaskAudit(db: DB) {
  const statements = [
    `CREATE TABLE IF NOT EXISTS task_audit(
      id bigserial PRIMARY KEY, run_id text NOT NULL, work_id text NOT NULL, kind text NOT NULL,
      detail jsonb NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now()
    )`,
    "CREATE INDEX IF NOT EXISTS task_audit_run_cursor ON task_audit(run_id,id)",
    "CREATE INDEX IF NOT EXISTS task_audit_expiry ON task_audit(recorded_at)",
    // Keep public business evidence and diagnostic metadata. Do not duplicate
    // document bodies, model transcripts, request secrets or URL credentials.
    String.raw`CREATE OR REPLACE FUNCTION agico_audit_detail(value jsonb) RETURNS jsonb
      LANGUAGE plpgsql IMMUTABLE AS $$
      DECLARE result jsonb; content text;
      BEGIN
        CASE jsonb_typeof(value)
          WHEN 'object' THEN
            SELECT COALESCE(jsonb_object_agg(key,agico_audit_detail(item)),'{}') INTO result
            FROM jsonb_each(value) AS entries(key,item)
            WHERE key !~* '(password|secret|api.?key|bearer|authorization|cookie|credential|tokens?$|^auth$|^raw|^html$|^text$|^pages$|^evidence$|^excel$|^stdout$|^stderr$|^prompt$)'
              OR key ~* '^(rawProposals|inputTokens|outputTokens|cachedInputTokens|reasoningTokens|totalTokens|promptTokens|completionTokens)$';
            RETURN result;
          WHEN 'array' THEN
            SELECT COALESCE(jsonb_agg(agico_audit_detail(item) ORDER BY idx),'[]') INTO result
            FROM jsonb_array_elements(value) WITH ORDINALITY AS entries(item,idx);
            RETURN result;
          WHEN 'string' THEN
            content := value #>> '{}';
            content := regexp_replace(content,'(https?://)[^/@[:space:]]+@','\1[redacted]@','gi');
            content := regexp_replace(content,'(https?://[^?#[:space:]]+)\?[^[:space:]#]*','\1','gi');
            content := regexp_replace(content,'((Bearer|Basic)[[:space:]]+)[^[:space:],;"]+','\1[redacted]','gi');
            content := regexp_replace(content,'((api[-_ ]?key|access[-_ ]?token|token|authorization|cookie|password|secret)[[:space:]]*[:=][[:space:]]*)[^[:space:],;"]+','\1[redacted]','gi');
            content := regexp_replace(content,'(sk-(proj-)?[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}|eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)','[redacted]','g');
            content := regexp_replace(content,'(^|[^0-9.])[0-9]{3}\.[0-9]{3}\.[0-9]{3}-[0-9]{2}([^0-9]|$)','\1[redacted]\2','g');
            RETURN to_jsonb(left(content,6000));
          ELSE RETURN value;
        END CASE;
      END $$`,
    `CREATE OR REPLACE FUNCTION agico_trace_run() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_TABLE_NAME = 'events' THEN
          INSERT INTO task_audit(run_id,work_id,kind,detail,recorded_at)
          SELECT NEW.run_id,NEW.run_id,'research.step',agico_audit_detail(jsonb_build_object(
            'event',NEW.kind,'message',NEW.message,'payload',NEW.payload,'eventId',NEW.id::text)),NEW.created_at
          WHERE NEW.run_id IS NOT NULL;
        ELSIF TG_TABLE_NAME = 'sources' THEN
          INSERT INTO task_audit(run_id,work_id,kind,detail,recorded_at)
          SELECT NEW.run_id,NEW.run_id,'research.source',agico_audit_detail(jsonb_build_object(
            'url',NEW.url,'title',NEW.title,'outcome',NEW.status,'digest',NEW.hash)),NEW.fetched_at
          WHERE NEW.run_id IS NOT NULL;
        ELSIF TG_TABLE_NAME = 'runs' THEN
          IF TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status
            OR OLD.cancel_requested IS DISTINCT FROM NEW.cancel_requested THEN
            INSERT INTO task_audit(run_id,work_id,kind,detail)
            VALUES(NEW.id,NEW.id,'research.state',agico_audit_detail(jsonb_build_object(
              'status',NEW.status,'stage',NEW.stage,'summary',NEW.summary,'resumeCount',NEW.resume_count,
              'parentId',NEW.parent_id,'cancelRequested',NEW.cancel_requested,'criteria',NEW.input)));
          END IF;
        ELSIF TG_TABLE_NAME = 'pro_batch_receipts' THEN
          IF TG_OP = 'INSERT' OR OLD.verification IS DISTINCT FROM NEW.verification
            OR OLD.original_sha256 IS DISTINCT FROM NEW.original_sha256 OR
            (OLD.companies IS NULL) IS DISTINCT FROM (NEW.companies IS NULL) THEN
            INSERT INTO task_audit(run_id,work_id,kind,detail)
            VALUES(NEW.run_id,NEW.run_id,'research.receipt',agico_audit_detail(jsonb_build_object(
              'batch',NEW.batch,'digest',NEW.original_sha256,'verification',NEW.verification,
              'companies',CASE WHEN jsonb_typeof(NEW.companies)='array' THEN jsonb_array_length(NEW.companies) END)));
          END IF;
        ELSIF TG_TABLE_NAME = 'company_contact_batches' THEN
          INSERT INTO task_audit(run_id,work_id,kind,detail)
          VALUES(NEW.run_id,NEW.id,'contacts.batch',jsonb_build_object('jobs',NEW.job_ids,'requestedAt',NEW.created_at,
            'acceptedBefore',NEW.accepted_before));
        ELSIF TG_TABLE_NAME = 'company_followups' THEN
          IF TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status OR OLD.error IS DISTINCT FROM NEW.error
            OR OLD.audit IS DISTINCT FROM NEW.audit OR OLD.changed_fields IS DISTINCT FROM NEW.changed_fields
            OR OLD.accepted IS DISTINCT FROM NEW.accepted
            OR (OLD.contact_progress - 'evidence') IS DISTINCT FROM (NEW.contact_progress - 'evidence') THEN
            INSERT INTO task_audit(run_id,work_id,kind,detail)
            VALUES(NEW.run_id,NEW.id,'contacts.step',agico_audit_detail(jsonb_build_object(
              'companyId',NEW.company_id,'purpose',NEW.purpose,'status',NEW.status,
              'startedAt',NEW.started_at,'finishedAt',NEW.finished_at,'error',NEW.error,
              'changedFields',NEW.changed_fields,'audit',NEW.audit,
              'missing',NEW.contact_progress->'missing','activeMs',NEW.contact_progress->'spentMs',
              'roundCount',CASE WHEN jsonb_typeof(NEW.contact_progress->'rounds')='array'
                THEN jsonb_array_length(NEW.contact_progress->'rounds') END,
              'round',NEW.contact_progress->'rounds'->-1,
              'accepted',COALESCE((SELECT jsonb_agg(jsonb_build_object(
                'field',v->'field','sourceUrl',v->'sourceUrl','roleStatus',v->'roleStatus',
                'routing',v->'routing'->'instruction','siteKind',v->'siteKind',
                'officialCompanyChannel',v->'officialCompanyChannel'))
                FROM jsonb_array_elements(CASE WHEN jsonb_typeof(NEW.accepted)='array' THEN NEW.accepted ELSE '[]' END) v),'[]'))));
          END IF;
        END IF;
        RETURN NEW;
      END $$`,
    `CREATE OR REPLACE TRIGGER agico_audit_run AFTER INSERT OR UPDATE ON runs
      FOR EACH ROW EXECUTE FUNCTION agico_trace_run()`,
    `CREATE OR REPLACE TRIGGER agico_audit_event AFTER INSERT ON events
      FOR EACH ROW EXECUTE FUNCTION agico_trace_run()`,
    `CREATE OR REPLACE TRIGGER agico_audit_source AFTER INSERT ON sources
      FOR EACH ROW EXECUTE FUNCTION agico_trace_run()`,
    `CREATE OR REPLACE TRIGGER agico_audit_receipt AFTER INSERT OR UPDATE ON pro_batch_receipts
      FOR EACH ROW EXECUTE FUNCTION agico_trace_run()`,
    `CREATE OR REPLACE TRIGGER agico_audit_contact_batch AFTER INSERT ON company_contact_batches
      FOR EACH ROW EXECUTE FUNCTION agico_trace_run()`,
    `CREATE OR REPLACE TRIGGER agico_audit_followup AFTER INSERT OR UPDATE ON company_followups
      FOR EACH ROW EXECUTE FUNCTION agico_trace_run()`,
  ];
  for (const sql of statements) await db.query(sql);
}

const age = `interval '${taskAuditDays} days'`;

export async function pruneTaskAudit(db: DB, now = new Date()) {
  await db.query(`DELETE FROM task_audit WHERE recorded_at < $1::timestamptz - ${age}`, [now.toISOString()]);
}

export async function readTaskAudit(db: DB, runId: string, after: string, now = new Date()) {
  const { rows } = await db.query<{ id:string; work_id:string; kind:string; detail:unknown; recorded_at:string }>(
    `SELECT id::text,work_id,kind,detail,recorded_at::text FROM task_audit
     WHERE run_id=$1 AND id>$2::bigint AND recorded_at >= $3::timestamptz - ${age}
     ORDER BY task_audit.id LIMIT 501`,[runId,after,now.toISOString()]);
  const entries=rows.slice(0,500);
  return {runId,retentionDays:taskAuditDays,entries,nextCursor:entries.at(-1)?.id ?? after,more:rows.length>500};
}
