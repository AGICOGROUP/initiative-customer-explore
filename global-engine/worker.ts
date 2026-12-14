import { deadlineReached, openWorkspace } from "./storage";
import { discoverCompanies } from "./upstream/lib/mining/discover";
import { enrichCompany } from "./upstream/lib/mining/enrich";
import { needsContactFill } from "./upstream/lib/contacts";
import { fillContacts } from "./upstream/lib/mining/reach";
import { allowWebsite } from "./upstream/lib/http";
import { watchSearch, failedSearches, watchReads, watchEntities } from "./events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Company } from "./upstream/lib/types";

const [file, id, token] = process.argv.slice(2);
const store = openWorkspace(file);
const { db } = store;
const job = store.job(id)!;
function owned() {
  if (store.job(id)?.token !== token) throw Error("任务已交接");
}
function commit(fn: () => void) {
  store.tx(() => {
    owned();
    fn();
  });
}
process.once("disconnect", () => process.exit(1));
function progress(note: string, discovery?: Parameters<typeof store.discoveryProgress>[1]) {
  commit(() => {
    db.prepare("UPDATE jobs SET note=?,updated=? WHERE id=?").run(
      note,
      Date.now(),
      id,
    );
    if (discovery) store.discoveryProgress(id,discovery);
    store.log(id, "进度", note);
  });
}
async function work() {
  const secret =
    process.env.AGICO_DEEPSEEK_KEY_FILE ||
    join(
      process.env.LOCALAPPDATA || "",
      "AGICO",
      "Workbench-secrets",
      "deepseek.key",
    );
  process.env.DEEPSEEK_API_KEY ||= readFileSync(secret, "utf8").trim();
  if (!process.env.DEEPSEEK_API_KEY) throw Error("搜索服务凭据缺失");
  process.env.DEEPSEEK_MODEL ||= "deepseek-flash";
  watchSearch((value) => commit(() => store.log(id, "网页搜索", value)));
  watchReads((value) => commit(() => store.log(id, "原文读取", value)));
  watchEntities((value) => commit(() => store.log(id, "主体识别", value)));
  if (job.phase === "discover") {
    const result = await discoverCompanies(
      job.country,
      job.industry,
      job.target,
      {
        onProgress: (p) => progress(p.message,{...p, stage:p.stage}),
      },
    );
    commit(() => {
      db.prepare("DELETE FROM cards WHERE run=?").run(job.run);
      for (const c of result.companies) {
        store.save(job.run, c);
        db.prepare("INSERT OR IGNORE INTO items(job,id) VALUES(?,?)").run(
          id,
          c.id,
        );
      }
      db.prepare("INSERT OR REPLACE INTO reports VALUES(?,?)").run(
        job.run,
        JSON.stringify(result.reports),
      );
      db.prepare("UPDATE jobs SET phase='enrich' WHERE id=?").run(id);
      db.prepare("UPDATE jobs SET note=?,updated=? WHERE id=?").run(
        `已发现 ${result.companies.length} 家，正在逐企背调`,
        Date.now(),
        id,
      );
      db.prepare("INSERT OR REPLACE INTO delivery_meta VALUES(?,?,?)").run(job.run,JSON.stringify(result.workflow),result.resolved.interpretation);
      store.log(id, "发现完成", {
        companies: result.companies.length,
        reports: result.reports,
        workflow: result.workflow,
      });
    });
  }
  const pending = store.pending(id);
  const companies = new Map(store.cards(job.run).map((c) => [c.id, c]));
  let next = 0;
  const investigate = async () => {
    while (next < pending.length) {
      const cid = pending[next++];
      const c = companies.get(cid)!;
      allowWebsite(c.website);
      commit(() =>
        store.log(id, "逐企开始", { id: cid, name: c.name, phase: job.kind }),
      );
      try {
        const updated: Company = await (job.kind === "discover"
          ? enrichCompany(c)
          : fillContacts(c));
        const changedFields = (
          [
            "website",
            "address",
            "sites",
            "phones",
            "emails",
            "contacts",
            "developments",
          ] as const
        ).filter((k) => JSON.stringify(c[k]) !== JSON.stringify(updated[k]));
        commit(() => {
          if (!store.settleItem(id,cid,job.kind === "contacts" && changedFields.length ? "changed" : "unchanged")) return;
          store.save(job.run, updated);
          store.recordCompletion(id,Date.now());
          store.log(id, "逐企回收", {
            id: cid,
            name: updated.name,
            changedFields,
            website: updated.website,
            emails: updated.emails,
            phones: updated.phones,
            contacts: updated.contacts,
            sources: updated.sources,
            notes: updated.notes,
          });
        });
      } catch (e) {
        commit(() => {
          if (!store.settleItem(id,cid,"error")) return;
          store.recordCompletion(id,Date.now());
          store.log(id, "逐企异常", {
            id: cid,
            error: String(e).slice(0, 400),
          });
        });
      }
      commit(() => db.prepare("UPDATE jobs SET updated=? WHERE id=?").run(Date.now(),id));
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(4, pending.length) }, investigate),
  );
  commit(() => {
    const errors = Number(
      db.prepare("SELECT COUNT(*) n FROM items WHERE job=? AND done=-1").get(id)
        ?.n,
    );
    const searchErrors = Number(
      db
        .prepare(
          "SELECT COUNT(*) n FROM audit WHERE job=? AND kind='网页搜索' AND json_extract(body,'$.error') IS NOT NULL",
        )
        .get(id)?.n,
    );
    const total = store.cards(job.run).length;
    const degraded = Boolean(errors || searchErrors || failedSearches());
    const changed = Number(
      db
        .prepare(
          "SELECT count(DISTINCT json_extract(body,'$.id')) n FROM audit WHERE job=? AND kind='逐企回收' AND json_array_length(body,'$.changedFields')>0",
        )
        .get(id)?.n,
    );
    const description =
      job.kind === "contacts"
        ? `处理 ${job.target} 家，${changed} 家档案有更新`
        : `已保存 ${total} 家`;
    if(job.kind==="discover" && !deadlineReached(job)){
      const missing=store.cards(job.run).filter(needsContactFill)
      if(missing.length){
        const batch=store.insert("contacts",job.country,job.industry,missing.length,1,job.run)
        db.prepare("UPDATE jobs SET deadline=? WHERE id=?").run(job.deadline,batch)
        db.prepare("INSERT INTO contact_jobs(job,scope,skipped) VALUES(?,'batch',?)").run(batch,total-missing.length)
        for(const c of missing)db.prepare("INSERT INTO items(job,id) VALUES(?,?)").run(batch,c.id)
        store.log(id,"进入联系人补齐",{batch,companies:missing.length})
      }
    }
    store.finish(
      id,
      degraded ? "partial" : "done",
      `${description}${degraded ? `，${errors} 家处理异常，${searchErrors} 次搜索异常` : ""}`,
    );
  });
}
try {
  await work();
} catch (e) {
  if (store.job(id)?.token === token)
    commit(() =>
      store.finish(
        id,
        (job.kind === "contacts" ? store.contactProgress(job).processed : store.cards(job.run).length) ? "partial" : "failed",
        String(e).slice(0, 400),
      ),
    );
} finally {
  db.close();
  process.disconnect?.();
}
