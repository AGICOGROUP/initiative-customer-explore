import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { estimateRemaining, type DiscoveryStage } from "./lib/progress";
import type { Company } from "./lib/types";
import { usableContacts } from "./lib/contact-quality";

export type Job = {
  id: string;
  run: string;
  kind: "discover" | "contacts";
  status: string;
  phase: string;
  country: string;
  industry: string;
  target: number;
  created: number;
  deadline: number;
  updated: number;
  note: string;
  token: string;
};
// Zero is the persisted no-deadline value; positive timestamps keep their legacy meaning.
export function deadlineReached(job: Pick<Job,"deadline">, now = Date.now()) {
  return job.deadline > 0 && job.deadline <= now;
}
export function openWorkspace(file: string) {
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA busy_timeout=8000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,run TEXT NOT NULL,kind TEXT NOT NULL,status TEXT NOT NULL,phase TEXT NOT NULL,country TEXT,industry TEXT,target INTEGER,created INTEGER,deadline INTEGER,updated INTEGER,note TEXT,token TEXT);
    CREATE UNIQUE INDEX IF NOT EXISTS one_discovery ON jobs(kind) WHERE kind='discover' AND status IN ('queued','running');
    CREATE TABLE IF NOT EXISTS cards(run TEXT NOT NULL,id TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(run,id));
    CREATE TABLE IF NOT EXISTS items(job TEXT NOT NULL,id TEXT NOT NULL,done INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(job,id));
    CREATE TABLE IF NOT EXISTS contact_jobs(job TEXT PRIMARY KEY REFERENCES jobs(id),scope TEXT NOT NULL CHECK(scope IN ('single','batch')),skipped INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS contact_updates(job TEXT NOT NULL,id TEXT NOT NULL,PRIMARY KEY(job,id),FOREIGN KEY(job,id) REFERENCES items(job,id));
    CREATE INDEX IF NOT EXISTS contact_jobs_by_run ON jobs(run,kind,created DESC);
    CREATE TABLE IF NOT EXISTS audit(seq INTEGER PRIMARY KEY,job TEXT NOT NULL,ts INTEGER NOT NULL,kind TEXT NOT NULL,body TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS audit_job ON audit(job,seq);
    CREATE TABLE IF NOT EXISTS native_sessions(job TEXT PRIMARY KEY,view TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS native_receipts(job TEXT NOT NULL,step TEXT NOT NULL,company TEXT NOT NULL,receipt TEXT NOT NULL,PRIMARY KEY(job,step,company));
    CREATE TABLE IF NOT EXISTS delivery_meta(run TEXT PRIMARY KEY,workflow TEXT NOT NULL,interpretation TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS reports(run TEXT PRIMARY KEY,body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS job_progress(job TEXT PRIMARY KEY REFERENCES jobs(id), started INTEGER NOT NULL DEFAULT 0,
      attempt INTEGER NOT NULL DEFAULT 0, stage TEXT, found INTEGER, done INTEGER, total INTEGER,
      samples TEXT NOT NULL DEFAULT '[]', outcome TEXT, scope TEXT);
    CREATE TABLE IF NOT EXISTS roster_versions(run TEXT NOT NULL,version TEXT NOT NULL,active INTEGER NOT NULL DEFAULT 0,review TEXT NOT NULL,original_excel BLOB NOT NULL,PRIMARY KEY(run,version));
    CREATE UNIQUE INDEX IF NOT EXISTS one_roster_version ON roster_versions(run) WHERE active=1;
    CREATE TABLE IF NOT EXISTS roster_cards(run TEXT NOT NULL,version TEXT NOT NULL,id TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(run,version,id),FOREIGN KEY(run,version) REFERENCES roster_versions(run,version));
    CREATE VIEW IF NOT EXISTS visible_cards AS
      SELECT c.run,c.id,c.body,c.rowid AS position FROM cards c
      WHERE NOT EXISTS(SELECT 1 FROM roster_versions v WHERE v.run=c.run AND v.active=1)
      UNION ALL
      SELECT c.run,c.id,c.body,c.rowid AS position FROM roster_cards c JOIN roster_versions v ON v.run=c.run AND v.version=c.version WHERE v.active=1;`);
  function tx<T>(fn: () => T) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const v = fn();
      db.exec("COMMIT");
      return v;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  function job(id: string) {
    return db.prepare("SELECT * FROM jobs WHERE id=?").get(id) as
      Job | undefined;
  }
  function log(id: string, kind: string, detail: unknown) {
    db.prepare("INSERT INTO audit(job,ts,kind,body) VALUES(?,?,?,?)").run(
      id,
      Date.now(),
      kind,
      JSON.stringify(detail),
    );
  }
  function insert(
    kind: Job["kind"],
    country: string,
    industry: string,
    target: number,
    hours: number | null,
    run?: string,
  ) {
    const id = randomUUID(),
      now = Date.now();
    db.prepare(
      "INSERT INTO jobs VALUES(?,?,?,'queued',?,?,?,?,?,?,?,'等待执行','')",
    ).run(
      id,
      run || id,
      kind,
      kind === "contacts" ? "contacts" : "discover",
      country,
      industry,
      target,
      now,
      hours === null ? 0 : now + hours * 3600000,
      now,
    );
    log(id, "提交", { kind, country, industry, target });
    return id;
  }
  function cards(run: string, original = false) {
    return db
      .prepare(original ? "SELECT body FROM cards WHERE run=? ORDER BY rowid" : "SELECT body FROM visible_cards WHERE run=? ORDER BY position")
      .all(run)
      .map((x) => {
        const company = JSON.parse(String(x.body)) as Company;
        if (original) return company;
        const contacts = usableContacts(company.contacts);
        if (contacts.length === company.contacts.length) return company;
        return {
          ...company,
          contacts,
          notes: company.notes.filter(note => !note.startsWith("补齐联系人：")),
        };
      });
  }
  function save(run: string, c: Company) {
    const version = activeRoster(run);
    if (version) {
      db.prepare("UPDATE roster_cards SET body=? WHERE run=? AND version=? AND id=?").run(JSON.stringify(c),run,version.version,c.id);
      return;
    }
    db.prepare(
      "INSERT INTO cards VALUES(?,?,?) ON CONFLICT(run,id) DO UPDATE SET body=excluded.body",
    ).run(run, c.id, JSON.stringify(c));
  }
  function activeRoster(run: string) {
    return db.prepare("SELECT version,review FROM roster_versions WHERE run=? AND active=1").get(run) as
      { version:string; review:string } | undefined;
  }
  function pending(id: string) {
    return db
      .prepare("SELECT id FROM items WHERE job=? AND done=0 ORDER BY rowid")
      .all(id)
      .map((x) => String(x.id));
  }
  // Called inside the worker's ownership and card-write transaction.
  function settleItem(job: string, id: string, outcome: "changed" | "unchanged" | "error") {
    const { changes } = db.prepare("UPDATE items SET done=? WHERE job=? AND id=? AND done=0")
      .run(outcome === "error" ? -1 : 1, job, id);
    if (changes && outcome === "changed")
      db.prepare("INSERT INTO contact_updates(job,id) VALUES(?,?)").run(job,id);
    return Boolean(changes);
  }
  const historicalOutcomes = new Map<string, { changed: number | null; startedAt: number | null }>();
  function historicalContactEvidence(job: string, succeeded: number) {
    if (historicalOutcomes.has(job)) return historicalOutcomes.get(job)!;
    const proof = db.prepare(`
      SELECT count(*) covered, coalesce(sum(changed),0) changed FROM (
        SELECT i.id, max(json_array_length(a.body,'$.changedFields') > 0) changed
        FROM audit a JOIN items i ON i.job=a.job AND i.id=json_extract(a.body,'$.id')
        WHERE a.job=? AND a.kind='逐企回收' AND i.done=1
          AND json_type(a.body,'$.changedFields')='array' GROUP BY i.id
      )
    `).get(job)!;
    const start = db.prepare("SELECT min(ts) started FROM audit WHERE job=? AND kind='启动'").get(job)?.started;
    const evidence = {
      changed: Number(proof.covered) === succeeded ? Number(proof.changed) : null,
      startedAt: start == null ? null : Number(start),
    };
    if (historicalOutcomes.size >= 50) historicalOutcomes.delete(historicalOutcomes.keys().next().value!);
    historicalOutcomes.set(job,evidence);
    return evidence;
  }
  function contactProgress(j: Job) {
    const metadata = db.prepare(`
      SELECT c.scope,c.skipped,p.started FROM contact_jobs c
      LEFT JOIN job_progress p ON p.job=c.job WHERE c.job=?
    `).get(j.id);
    const counts = db.prepare(`
      SELECT count(*) total, count(*) FILTER (WHERE i.done=1) succeeded,
        count(*) FILTER (WHERE i.done=-1) errors,
        count(u.id) FILTER (WHERE i.done=1) changed
      FROM items i LEFT JOIN contact_updates u ON u.job=i.job AND u.id=i.id WHERE i.job=?
    `).get(j.id)!;
    const total = Number(counts.total);
    const succeeded = Number(counts.succeeded);
    const errors = Number(counts.errors);
    const running = j.status === "running" || j.status === "queued";
    const legacy = !metadata && !running ? historicalContactEvidence(j.id,succeeded) : null;
    const changed = metadata ? Number(counts.changed) : legacy?.changed ?? null;
    return {
      id: j.id,
      scope: metadata ? metadata.scope : null,
      status: j.status,
      timeLimit: j.status === "partial" && j.note.startsWith("已到时间上限"),
      total,
      processed: succeeded + errors,
      remaining: total - succeeded - errors,
      changed,
      unchanged: changed === null ? null : succeeded - changed,
      errors,
      skipped: metadata ? Number(metadata.skipped) : null,
      startedAt: metadata?.started ? Number(metadata.started) : legacy?.startedAt ?? null,
      finishedAt: running ? null : j.updated,
      observedAt: Date.now(),
    };
  }
  function runContactProgress(run: string) {
    const latest = db.prepare(`
      SELECT j.* FROM jobs j JOIN contact_jobs c ON c.job=j.id
      WHERE j.run=? AND j.kind='contacts' AND c.scope='batch'
      ORDER BY (j.status IN ('queued','running')) DESC,j.created DESC,j.rowid DESC LIMIT 1
    `).get(run) as Job | undefined;
    if (latest) return contactProgress(latest);
    const legacy = db.prepare(`
      SELECT j.* FROM jobs j LEFT JOIN contact_jobs c ON c.job=j.id
      WHERE j.run=? AND j.kind='contacts' AND c.job IS NULL
      ORDER BY (j.status IN ('queued','running')) DESC,j.created DESC,j.rowid DESC LIMIT 1
    `).get(run) as Job | undefined;
    return legacy ? contactProgress(legacy) : null;
  }
  function startProgress(id: string, now: number) {
    db.prepare(`INSERT INTO job_progress(job,started,attempt) VALUES(?,?,?)
      ON CONFLICT(job) DO UPDATE SET started=CASE WHEN started=0 THEN excluded.started ELSE started END,
        attempt=excluded.attempt, samples='[]'`).run(id,now,now);
  }
  function discoveryProgress(id: string, p: {stage:DiscoveryStage;found:number;done:number;total:number}) {
    db.prepare(`INSERT INTO job_progress(job,stage,found,done,total) VALUES(?,?,?,?,?)
      ON CONFLICT(job) DO UPDATE SET stage=excluded.stage,found=excluded.found,done=excluded.done,total=excluded.total`)
      .run(id,p.stage,p.found,p.done,p.total);
  }
  function recordCompletion(id: string, now: number) {
    const row = db.prepare("SELECT samples FROM job_progress WHERE job=?").get(id);
    const samples: number[] = JSON.parse(String(row?.samples ?? "[]"));
    const next = [...samples.filter(at=>at >= now - 300_000),now].slice(-256);
    db.prepare(`INSERT INTO job_progress(job,samples) VALUES(?,?)
      ON CONFLICT(job) DO UPDATE SET samples=excluded.samples`).run(id,JSON.stringify(next));
  }
  function taskProgress(j: Job, saved: number, now = Date.now()) {
    const row = db.prepare("SELECT * FROM job_progress WHERE job=?").get(j.id);
    const items = j.phase === "discover" ? undefined : db.prepare(
      "SELECT count(*) total, count(CASE WHEN done=1 THEN 1 END) successful, count(CASE WHEN done=-1 THEN 1 END) errors FROM items WHERE job=?",
    ).get(j.id);
    const waiting = j.status === "queued";
    const terminal = !waiting && j.status !== "running";
    const started = Number(row?.started || 0);
    const total = Number(items?.total ?? row?.total ?? 0);
    const successful = Number(items?.successful ?? 0);
    const errors = Number(items?.errors ?? 0);
    const processed = items ? successful + errors : Number(row?.done ?? 0);
    const remaining = Math.max(0,total - processed);
    return { stage: j.phase === "discover" ? row?.stage ?? "discover" : j.phase,
      found: Number(row?.found ?? saved), total, processed, remaining, successful, errors,
      elapsedMs: waiting && !started ? 0 : Math.max(0,(terminal ? j.updated : now) - (started || j.created)),
      startApproximate: !started && !waiting,
      endedAt: terminal ? j.updated : null, outcome: row?.outcome ?? j.status,
      saved: j.kind === "discover" ? saved : successful,
      scope: j.kind === "contacts"
        ? db.prepare("SELECT scope FROM contact_jobs WHERE job=?").get(j.id)?.scope ?? null
        : row?.scope ?? null,
      etaMinutes: j.status === "running" && items ? estimateRemaining(JSON.parse(String(row?.samples ?? "[]")),Number(row?.attempt ?? 0),remaining,now) : null,
    };
  }
  function finish(id: string, status: string, note: string, outcome = status) {
    db.prepare(
      "UPDATE jobs SET status=?,note=?,updated=?,token='' WHERE id=?",
    ).run(status, note, Date.now(), id);
    db.prepare(`INSERT INTO job_progress(job,outcome) VALUES(?,?)
      ON CONFLICT(job) DO UPDATE SET outcome=excluded.outcome`).run(id,outcome);
    log(id, status, note);
  }
  function clearRecords() {
    return tx(() => {
      if (db.prepare("SELECT 1 FROM jobs WHERE status IN ('queued','running') LIMIT 1").get()) return false;
      db.exec(`DELETE FROM contact_updates; DELETE FROM contact_jobs; DELETE FROM job_progress;
        DELETE FROM roster_cards; DELETE FROM roster_versions; DELETE FROM items;
        DELETE FROM native_sessions; DELETE FROM native_receipts; DELETE FROM delivery_meta;
        DELETE FROM reports; DELETE FROM cards; DELETE FROM audit; DELETE FROM jobs;`);
      historicalOutcomes.clear();
      return true;
    });
  }
  return { db, tx, job, log, insert, cards, save, pending, finish, startProgress, discoveryProgress, recordCompletion, taskProgress, settleItem, contactProgress, runContactProgress, activeRoster, clearRecords };
}
