import { agent } from "./agent";
import {
  discoverySchema,
  dossierSchema,
  validateDossier,
  prepareDossier,
} from "./domain";
import { verifyEvidence } from "./evidence";
import type { Store } from "./store";
import { createHash } from "node:crypto";

export class Worker {
  busy = false;
  controller: AbortController | undefined;
  constructor(private store: Store) {}
  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      const rows = await this.store.db.query<any>(
        `UPDATE runs SET status='running',stage='规划',updated_at=now() WHERE id=(SELECT id FROM runs WHERE status='queued' ORDER BY created_at LIMIT 1) RETURNING *`,
      );
      if (rows.rows[0]) await this.execute(rows.rows[0]);
    } finally {
      this.busy = false;
    }
  }
  async execute(run: any) {
    const { id, input } = run;
    this.controller = new AbortController();
    const signal = AbortSignal.any([
      this.controller.signal,
      AbortSignal.timeout(
        Math.min(
          input.minutes * 60000,
          Number(process.env.RESEARCH_TIMEOUT_SECONDS || 900) * 1000,
        ),
      ),
    ]);
    const cancelled = setInterval(async () => {
      try {
        if ((await this.store.run(id))?.cancel_requested)
          this.controller?.abort();
      } catch {}
    }, 1000);
    const event = (kind: string, message: string, data?: unknown) =>
      this.store.event(id, kind, message, data);
    let saved = 0,
      hadErrors = false;
    try {
      let discovery = run.checkpoint.discovery;
      if (!discovery) {
        await this.store.stage(id, "多方向发现");
        const existing: any[] = await this.store.cards();
        const scopes = await this.store.db.query(
          "SELECT input,discovery,updated_at FROM search_scopes ORDER BY updated_at DESC LIMIT 20",
        );
        discovery = await agent(
          `任务条件：${JSON.stringify(input)}。历史方向及覆盖（避免无理由重复，应沿未查范围继续，复用时核实资料时效）：${JSON.stringify(scopes.rows)}。已有企业名称（只能用于去重或定位，不继承旧结论）：${JSON.stringify(existing.map((c) => ({ name: c.dossier.name, country: c.dossier.country, website: c.dossier.website })).slice(0, 100))}。mode=refresh时优先重新核实这些相关企业，mode=discover优先发现不在名单中的匹配企业。真实搜索至少两类方向，优先官网和原始项目/行业资料。找至多 ${input.target} 家匹配候选，不凑数。输出实际查询、覆盖范围、下一步及候选；不能凭记忆编企业。`,
          discoverySchema,
          signal,
          event,
        );
        await this.store.checkpoint(id, { discovery, done: [] });
        const scopeKey = createHash("sha256")
          .update(
            JSON.stringify([
              input.country,
              input.type,
              input.product,
              input.notes,
            ]),
          )
          .digest("hex");
        await this.store.db.query(
          "INSERT INTO search_scopes(id,input,discovery,last_run_id) VALUES($1,$2,$3,$4) ON CONFLICT(id) DO UPDATE SET discovery=EXCLUDED.discovery,last_run_id=EXCLUDED.last_run_id,updated_at=now()",
          [scopeKey, JSON.stringify(input), JSON.stringify(discovery), id],
        );
      }
      const done: string[] = [...(run.checkpoint.done || [])];
      for (const candidate of discovery.candidates.slice(0, input.target)) {
        if (done.includes(candidate.name)) continue;
        if (signal.aborted) throw Error("任务到达时间上限或已取消");
        try {
          await this.store.stage(id, `深度调查 · ${candidate.name}`);
          let dossier = await agent(
            `画像：${JSON.stringify(input)}。候选：${JSON.stringify(candidate)}。逐家深挖，实际读取业务/联系/项目/新闻等页面并补查关键缺口。调查主体与地点、业务/设备适配、体量/设施、近期相关活动、项目/采购角色和关键联系渠道。只用真实正文原文摘录（短摘录），每事实明确来源URL。联系方式channel只填准确邮箱/电话/官方联系页URL，其他描述放status。记录缺口和实际补查路径。depth仅在上述类别都实际调查后为complete；没有公开需求不淘汰匹配企业。开发价值0-9为参考，与体量、活跃、可联系性分开。未知score为null。不把项目中标等同采购搅拌站。不编造公司能力。返回完整客户专属档案。`,
            dossierSchema,
            signal,
            event,
          );
          dossier = validateDossier(prepareDossier(dossier));
          await this.store.stage(id, `核对证据 · ${candidate.name}`);
          dossier = await verifyEvidence(this.store, id, dossier, signal);
          await this.store.save(id, dossier);
          saved++;
          if (dossier.depth === "complete") done.push(candidate.name);
          await this.store.checkpoint(id, { discovery, done });
        } catch (e) {
          if (signal.aborted) throw e;
          hadErrors = true;
          await event("customer_error", `该候选调查未完成：${candidate.name}`, {
            error: String(e),
          });
        }
      }
      const cards: any[] = await this.store.cards(id);
      const complete = cards.filter(
        (c) => c.dossier.depth === "complete" && c.dossier.match === "matched",
      ).length;
      await this.store.finish(
        id,
        hadErrors || cards.some((c) => c.dossier.depth !== "complete")
          ? "partial"
          : "completed",
        `已保存 ${cards.length} 家，深查完成且匹配 ${complete} 家。覆盖：${discovery.coverage}。未查范围：${discovery.nextSteps.join("；")}`,
      );
    } catch (e) {
      const wasCancelled = (await this.store.run(id)).cancel_requested;
      await this.store.finish(
        id,
        wasCancelled
          ? "cancelled"
          : saved || (await this.store.cards(id)).length
            ? "partial"
            : "failed",
        `保留已保存结果。${String(e).slice(0, 1200)}`,
      );
    } finally {
      clearInterval(cancelled);
      this.controller = undefined;
    }
  }
}
