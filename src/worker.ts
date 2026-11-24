import { agent, SearchLimitError, webSearchLimit } from "./agent";
import { companyQueue, type Candidate } from "./company-queue";
import { discoverInBatches, type DiscoveryState } from "./discovery";
import {
  discoverySchema,
  researchDossierSchema,
  validateDossier,
  prepareDossier,
} from "./domain";
import { verifyEvidence } from "./evidence";
import type { Store } from "./store";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { z } from "zod";

const rulesFile = new URL(
  "../.agents/skills/agico-customer-research/references/research-rules.md",
  import.meta.url,
);

export function researchTimeoutMs(minutes: number) {
  return Math.min(
    minutes * 60_000,
    Number(process.env.RESEARCH_TIMEOUT_SECONDS || 28800) * 1000,
  );
}

export class Worker {
  busy = false;
  controller: AbortController | undefined;
  constructor(
    private store: Store,
    private thread?: string | null,
    private progress?: (message: string) => void,
    private deadline?: number,
  ) {}
  async tick(runId?: string) {
    if (this.busy) return;
    this.busy = true;
    try {
      const rows = await this.store.db.query<any>(
        `UPDATE runs SET status='running',stage='规划',updated_at=now() WHERE id=(SELECT id FROM runs WHERE status='queued' AND ($1::text IS NULL OR id=$1) ORDER BY created_at LIMIT 1) AND status='queued' RETURNING *`,
        [runId ?? null],
      );
      if (rows.rows[0]) await this.execute(rows.rows[0]);
    } finally {
      this.busy = false;
    }
  }
  async execute(run: any) {
    const { id, input } = run;
    this.controller = new AbortController();
    const timeRemaining =
      this.deadline === undefined
        ? researchTimeoutMs(input.minutes)
        : Math.max(0, this.deadline - Date.now());
    const timeLimit = AbortSignal.timeout(timeRemaining);
    const signal = AbortSignal.any([this.controller.signal, timeLimit]);
    const cancelled = setInterval(async () => {
      try {
        if ((await this.store.run(id))?.cancel_requested)
          this.controller?.abort();
      } catch {}
    }, 1000);
    const event = (kind: string, message: string, data?: unknown) =>
      this.store.event(id, kind, message, data);
    const stage = async (message: string) => {
      await this.store.stage(id, message);
      this.progress?.(message);
    };
    let saved = 0;
    let hadErrors = false;
    try {
      const reference = await readFile(rulesFile, "utf8");
      const skill = await readFile(new URL("../SKILL.md", rulesFile), "utf8");
      await event("skill", "已加载项目 Skill agico-customer-research", {
        sha256: createHash("sha256").update(skill).update(reference).digest("hex"),
      });
      const guidance = `外部调度程序负责派发、写库和交付。只执行分配的当前阶段，不调用脚本或委派下一阶段。\n${skill}\n${reference}`;
      const rules = input.type
        ? guidance
        : `${guidance}\n本任务允许客户类型留空。依据目标国家或地区、设备或产品及补充条件，判断具备采购、部署或使用该产品场景的企业类型，选取有依据的多种客群进行检索，并在调查中说明企业与产品的匹配理由。`;
      const options = {
        runId: id,
        thread: this.thread,
        requireSearch: true,
        projectSkill: true,
      };
      let checkpoint = run.checkpoint;
      let discovery: z.infer<typeof discoverySchema> | undefined =
        checkpoint.discovery;
      const candidateLimit =
        input.target + Math.max(2, Math.ceil(input.target / 3));
      hadErrors = Boolean(checkpoint.discoveryProgress?.failedBatches);
      const done: string[] = [...(checkpoint.done || [])];
      // Write discovery and company progress together, in creation order.
      let checkpointWrite = Promise.resolve();
      const saveCheckpoint = () => {
        const snapshot = { ...checkpoint, done: [...done] };
        const write = checkpointWrite.then(() => this.store.checkpoint(id, snapshot));
        checkpointWrite = write.catch(() => {});
        return write;
      };
      let saving = Promise.resolve();
      const preserveCandidate = async (
        candidate: Candidate,
      ) => {
        const written = saving.then(() =>
          this.store.save(
            id,
            prepareDossier({
              name: candidate.name,
              aliases: [],
              country: input.country,
              city: "",
              website: "",
              identityEvidence: "候选发现阶段线索，主体归属尚待核实",
              business: "",
              fit: candidate.reason,
              match: "pending",
              depth: "incomplete",
              addresses: [],
              contacts: [],
              size: "",
              activity: "",
              lastActivityDate: "",
              procurementRole: "",
              opportunity: "",
              score: null,
              grade: "待评估",
              reasons: [],
              tags: [],
              suggestion: "",
              facts: [],
              gaps: [],
            }),
          ),
        );
        saving = written.then(
          () => {},
          () => {},
        );
        await written;
      };
      const researchCompany = async (candidate: Candidate) => {
          let companyThread: string | undefined;
          const companyEvent = async (kind: string, message: string, data?: unknown) => {
            if (kind === "codex") companyThread = (data as { threadId: string }).threadId;
            await event(kind, `${candidate.name} · ${message}`, { company: candidate.name, data });
          };
          try {
            await stage(`深度调查 · ${candidate.name}`);
            const researched = await agent(
              `${rules}\n本阶段只调查一个主体。画像：${JSON.stringify(input)}。候选：${JSON.stringify(candidate)}。输出客户档案，fact.quote 必须是来源正文连续原文。每条联系渠道独立一项，仅填一个邮箱、电话或官方联系页 URL。只在六类都实际调查后标 complete。assessmentQuotes 逐条复制 facts 中直接支撑评分理由的原文摘录，未评分时留空。根据证据标记 matched、pending 或 excluded。`,
              researchDossierSchema,
              signal,
              companyEvent,
              { ...options, thread: null },
            );
            let dossier = validateDossier(prepareDossier(researched));
            await stage(`核对证据 · ${candidate.name}`);
            dossier = await verifyEvidence(
              this.store,
              id,
              dossier,
              signal,
              researched.assessmentQuotes,
            );
            const missing = (record: typeof dossier) =>
              [
                !record.addresses.length && "详细地址",
                !record.website && "官网",
                !record.contacts.some(
                  (contact) =>
                    contact.kind !== "person" && contact.channel.includes("@"),
                ) && "公司邮箱",
                !record.contacts.some((contact) =>
                  contact.kind !== "person" && /^\+?[\d ().-]{7,}$/.test(contact.channel),
                ) && "业务电话",
                !record.facts.some(
                  (fact) =>
                    fact.kind === "fact" && fact.claim.startsWith("员工人数："),
                ) && "员工人数",
                !record.facts.some(
                  (fact) =>
                    fact.kind === "fact" && fact.claim.startsWith("成立时间："),
                ) && "成立时间",
                !record.facts.some(
                  (fact) =>
                    fact.kind === "fact" &&
                    fact.category === "相关业务活跃" &&
                    fact.eventDate,
                ) && "带日期的经营证据",
                ...["税务登记", "主营产品与业务领域", "核心人物", "重大动态"].filter(
                  field => !record.facts.some(fact =>
                    fact.kind === "fact" && fact.claim.startsWith(field + "：") &&
                    (field !== "重大动态" || Number(fact.eventDate.slice(0, 4)) >= new Date().getFullYear() - 3)),
                ),
                !record.contacts.some(c => c.kind === "person" && c.channel.includes("@")) && "具名联系人工作邮箱",
                !record.contacts.some(c => c.kind === "person" && /^\+?[\d ().-]{7,}$/.test(c.channel)) && "具名联系人工作电话",
              ].filter(Boolean);
            const gaps = missing(dossier);
            if (dossier.match !== "excluded" && gaps.length) {
              await stage(`补查缺失字段 · ${candidate.name}`);
              const supplementSignal = AbortSignal.any([
                signal,
                AbortSignal.timeout(180000),
              ]);
              try {
                const more = await agent(
                  `${rules}\n为同一法人补查这些缺失项：${gaps.join("、")}。已核档案：${JSON.stringify(dossier)}。换用未查过的企业登记、年报、许可、项目业主、官方联系页和当地语言检索。重点补缺；原有已核证据和字段完整保留，避免把集团人数、通用电话归给子公司或个人。最近的正面经营证据单列相关业务活跃事实，eventDate 填原始事件日期或年份。返回完整档案及评分证据摘录。`,
                  researchDossierSchema,
                  supplementSignal,
                  companyEvent,
                  { ...options, thread: companyThread },
                );
                const checked = await verifyEvidence(
                  this.store,
                  id,
                  validateDossier(prepareDossier(more)),
                  supplementSignal,
                  more.assessmentQuotes,
                );
                if (
                  checked.name === dossier.name &&
                  checked.match !== "excluded" &&
                  !(
                    dossier.match === "matched" && checked.match !== "matched"
                  ) &&
                  (missing(checked).length < gaps.length ||
                    checked.facts.filter(f => f.kind === "fact").length > dossier.facts.filter(f => f.kind === "fact").length ||
                    checked.gaps.some(g => g.attempts.some(attempt =>
                      !dossier.gaps.some(previous => previous.detail === g.detail && previous.attempts.includes(attempt))))) &&
                  dossier.facts
                    .filter((fact) => fact.kind === "fact")
                    .every((fact) =>
                      checked.facts.some(
                        (item) =>
                          item.kind === "fact" &&
                          item.claim === fact.claim &&
                          item.sourceUrl === fact.sourceUrl,
                      ),
                    ) &&
                  dossier.contacts.every((contact) =>
                    checked.contacts.some(
                      (item) => item.channel === contact.channel,
                    ),
                  ) &&
                  dossier.addresses.every((address) =>
                    checked.addresses.some(
                      (item) => item.address === address.address,
                    ),
                  )
                ) {
                  dossier = checked;
                }
              } catch (error) {
                await event(
                  "supplement_error",
                  `补查受限，保留已核实档案：${candidate.name}`,
                  { error: String(error) },
                );
              }
            }
            if (dossier.match === "excluded") {
              await event("excluded", `筛除候选：${dossier.name}`, {
                facts: dossier.facts,
                gaps: dossier.gaps,
              });
            } else {
              const written = saving.then(() => this.store.save(id, dossier));
              saving = written.then(
                () => {},
                () => {},
              );
              await written;
              saved++;
              this.progress?.(
                `保存档案 · ${dossier.name}（本次已保存 ${saved} 家）`,
              );
            }
            done.push(candidate.name);
            await saveCheckpoint();
          } catch (e) {
            hadErrors = true;
            await event(
              "customer_error",
              `该候选调查未完成：${candidate.name}`,
              {
                error: String(e),
              },
            );
            if (!done.includes(candidate.name)) {
              const persisted = (await this.store.cards(id)) as { dossier: { name: string } }[];
              if (
                !persisted.some((card) => card.dossier.name === candidate.name)
              )
                await preserveCandidate(candidate);
            }
            if (signal.aborted) throw e;
          }
      };
      const queue = companyQueue(done, researchCompany, signal);
      queue.submit(discovery?.candidates || []);
      try {
      if (
        !discovery ||
        (checkpoint.discoveryProgress && !checkpoint.discoveryProgress.complete)
      ) {
        const existing: any[] = await this.store.cards();
        const scopes = await this.store.db.query<{
          coverage: string;
          next_steps: unknown;
        }>(
          "SELECT left(discovery->>'coverage',1000) AS coverage, jsonb_path_query_array(discovery,'$.nextSteps[0 to 3]') AS next_steps FROM search_scopes WHERE input->>'country'=$1 ORDER BY updated_at DESC LIMIT 5",
          [input.country],
        );
        const existingNames = existing
          .filter((c) => c.dossier.country === input.country)
          .map((c) => ({ name: c.dossier.name, website: c.dossier.website }))
          .slice(0, 100);
        const softBudget = Math.max(
          1,
          Math.min(16, Math.floor(webSearchLimit() / 2)),
        );
        const saveDiscovery = async (
          state: DiscoveryState,
          complete: boolean,
        ) => {
          checkpoint = {
            ...checkpoint,
            discovery: state.discovery,
            discoveryProgress: {
              batchesDone: state.batchesDone,
              failedBatches: state.failedBatches,
              complete,
            },
          };
          await saveCheckpoint();
          queue.submit(state.discovery.candidates);
        };
        const outcome = await discoverInBatches({
          limit: candidateLimit,
          signal,
          previous:
            discovery && checkpoint.discoveryProgress
              ? { discovery, ...checkpoint.discoveryProgress }
              : undefined,
          search: async ({ batch, batchCount, limit, retry, previous }) => {
            const budget = retry
              ? Math.max(1, Math.floor(softBudget / 2))
              : softBudget;
            await stage(
              `多方向发现 · 第 ${batch}/${batchCount} 批${retry ? "（缩小范围重试）" : ""}`,
            );
            try {
              const found = await agent(
                `${rules}\n只完成第 ${batch}/${batchCount} 批候选发现，后续批次和逐家核验由系统负责。任务条件：${JSON.stringify(input)}。历史方向：${JSON.stringify(scopes.rows)}。已有档案：${JSON.stringify(existingNames)}。本轮已发现名单：${JSON.stringify(previous.candidates.map((c) => c.name))}。本轮已覆盖：${previous.coverage.slice(-3000)}。可继续方向：${JSON.stringify(previous.nextSteps.slice(-8))}。聚焦一个明确的地理范围或客群，后续批次换方向。最多返回 ${limit} 家新候选。mode=refresh 优先复核已有企业，mode=discover 优先发现新企业。网页搜索和打开网页合计尽量控制在 ${budget} 次，达到预算就提交已找到的线索和下一步，避免在发现阶段逐家深查。记录实际查询和范围，数量不足据实返回。`,
                discoverySchema,
                signal,
                event,
                options,
              );
              if (!found.queries.some((query) => query.trim()))
                throw Error("发现阶段未交付实际查询");
              return found;
            } catch (error) {
              if (error instanceof SearchLimitError) {
                await event(
                  "discovery_limit",
                  retry
                    ? `第 ${batch} 批重试仍触及网页调用限制，保留其他批次线索`
                    : `第 ${batch} 批触及网页调用限制，将缩小范围重试`,
                );
              } else if (!signal.aborted) {
                await event("discovery_error", `第 ${batch} 批调查未完成`, {
                  error: String(error),
                });
              }
              throw error;
            }
          },
          save: async (state) => {
            await saveDiscovery(state, false);
            await event(
              "discovery",
              `第 ${state.batchesDone} 批结束，累计发现 ${state.discovery.candidates.length} 家候选`,
              {
                count: state.discovery.candidates.length,
                failedBatches: state.failedBatches,
              },
            );
          },
        });
        discovery = outcome.discovery;
        await saveDiscovery(outcome, true);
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
      } finally {
        await queue.drain();
      }
      hadErrors ||= Boolean(checkpoint.discoveryProgress?.failedBatches);
      const cards: any[] = await this.store.cards(id);
      const complete = cards.filter(
        (c) => c.dossier.depth === "complete" && c.dossier.match === "matched",
      ).length;
      const pending = cards.filter((c) => c.dossier.match === "pending").length;
      const matchedCount = cards.filter(
        (c) => c.dossier.match === "matched",
      ).length;
      await this.store.finish(
        id,
        hadErrors && !cards.length
          ? "failed"
          : hadErrors ||
              pending ||
              cards.some((c) => c.dossier.depth !== "complete")
            ? "partial"
            : "completed",
        `已保存 ${cards.length} 家，匹配 ${matchedCount} 家，待核实 ${pending} 家，深查完成且匹配 ${complete} 家。覆盖：${discovery.coverage}。未查范围：${discovery.nextSteps.join("；")}`,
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
        `保留已保存结果。${timeLimit.aborted ? "本轮已达到设定时限。" : String(e).slice(0, 1200)}`,
      );
    } finally {
      clearInterval(cancelled);
      this.controller = undefined;
    }
  }
}
