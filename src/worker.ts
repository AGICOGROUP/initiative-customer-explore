import { agent, SearchLimitError, webSearchLimit } from "./agent";
import { companyQueue, type Candidate } from "./company-queue";
import { discoverInBatches, type DiscoveryState } from "./discovery";
import {
  auditContactFields,
  companySources,
  mergeContactFollowup,
  reassessFollowup,
  reviewUrl,
  sourceReviews,
} from "./contact-followup";
import {
  contactFollowupSchema,
  discoverySchema,
  researchDossierSchema,
  validateDossier,
  prepareDossier,
  type ResearchSubmission,
  type Dossier,
} from "./domain";
import {
  createPublicReader,
  verifyEvidence,
  type PublicPage,
} from "./evidence";
import type { Store } from "./store";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { z } from "zod";
import { researchProgress } from "./research-progress";
import { reconcileWebsite } from "./website-evidence";

const skillName = "initiative-customer-explore";
const skillDirectory = new URL(
  `../.agents/skills/${skillName}/`,
  import.meta.url,
);
const contactFieldsTask =
  "逐项查官网、企业或部门工作邮箱、实际地址、关键联系人姓名、当前任职、个人工作邮箱、个人工作电话。fieldReviews 的七个字段分别提交 outcome、detail 和真实查过的查询词或网址 attempts；个人邮箱和电话一项查到就提交一项。查到资料即填对应的 website/websiteEvidence、addresses、people 或 contacts，不只写在事实、分析、gaps 或回执里。找到但未证实的线索也写入对应结构并说明待核原因，带具体来源。每条证据给实际正文 URL，长文件记页码，连续原文写在 websiteEvidence、people 或对应 facts 中，保留所属法人、厂站、部门或个人。总机、统一邮箱与企业表单填 general/department，具名人员使用 person，禁止把公共渠道填入个人字段。";

export function researchTimeoutMs(minutes: number) {
  return Math.min(
    minutes * 60_000,
    Number(process.env.RESEARCH_TIMEOUT_SECONDS || 28800) * 1000,
  );
}

// Keep field-level provenance when a document could not be fetched or a quote
// did not establish attribution. These leads stay outside the verified fields.
export function retainResearchLeads(
  d: Dossier,
  original: ResearchSubmission | undefined,
  candidate: Candidate,
) {
  d.candidateName = candidate.name;
  if (original) {
    d.unverifiedContacts = original.contacts.filter(
      (c) =>
        c.channel.trim() &&
        c.sourceUrl.trim() &&
        !d.contacts.some(
          (v) =>
            v.kind === c.kind &&
            v.name.toLowerCase() === c.name.toLowerCase() &&
            v.channel.toLowerCase() === c.channel.toLowerCase(),
        ),
    );
    d.unverifiedPeople = original.people.filter(
      (p) =>
        p.name.trim() &&
        p.sourceUrl.trim() &&
        !d.people?.some(
          (v) =>
            v.name === p.name &&
            (!p.role || v.role === p.role),
        ),
    );
    d.unverifiedAddresses = original.addresses.filter(
      (a) =>
        a.address.trim() &&
        a.sourceUrl.trim() &&
        !d.addresses.some((v) => v.address === a.address),
    );
  }
  const site = original?.website || candidate.website;
  if (!d.website && !d.unverifiedWebsite && site)
    d.unverifiedWebsite = {
      url: site,
      sourceUrl: original?.websiteEvidence.sourceUrl || site,
      reason: "发现的域名与目标企业的关系待核实",
    };
  return d;
}

export class Worker {
  busy = false;
  controller: AbortController | undefined;
  constructor(
    private store: Store,
    private thread?: string | null,
    private progress?: (message: string) => void,
    private deadline?: number,
    private companyConcurrency?: number,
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
      const reference = await readFile(
        new URL("references/research-rules.md", skillDirectory),
        "utf8",
      );
      const skill = await readFile(new URL("SKILL.md", skillDirectory), "utf8");
      await event("skill", `已加载项目 Skill ${skillName}`, {
        sha256: createHash("sha256")
          .update(skill)
          .update(reference)
          .digest("hex"),
      });
      const guidance = `外部调度程序负责队列、写库和交付。执行分配的当前阶段，不调用脚本。公司背调由主代理派发给原生子代理，背调子代理只负责其分配的公司。\n${skill}\n${reference}`;
      const rules = input.type
        ? guidance
        : `${guidance}\n本任务允许客户类型留空。依据目标国家或地区、设备或产品及补充条件，判断具备采购、部署或使用该产品场景的企业类型，选取有依据的多种客群进行检索，并在调查中说明企业与产品的匹配理由。`;
      const options = {
        runId: id,
        thread: this.thread,
        requireSearch: true,
        projectSkill: true,
      };
      const readPage = createPublicReader(signal);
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
        const write = checkpointWrite.then(() =>
          this.store.checkpoint(id, snapshot),
        );
        checkpointWrite = write.catch(() => {});
        return write;
      };
      let saving = Promise.resolve();
      const preserveCandidate = async (
        candidate: Candidate,
        submission?: ResearchSubmission,
      ) => {
        const written = saving.then(() =>
          this.store.save(
            id,
            retainResearchLeads(
              prepareDossier({
                name: submission?.name || candidate.name,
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
              submission,
              candidate,
            ),
          ),
        );
        saving = written.then(
          () => {},
          () => {},
        );
        await written;
      };
      const researchCompany = async (candidate: Candidate) => {
        let submission: ResearchSubmission | undefined;
        let checked: Dossier | undefined;
        const companyEvent = async (
          kind: string,
          message: string,
          data?: unknown,
        ) => {
          await event(kind, `${candidate.name} · ${message}`, {
            company: candidate.name,
            data,
          });
        };
        const saveDossier = async (dossier: Dossier) => {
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
        };
        try {
          await stage(`深度调查 · ${candidate.name}`);
          submission = await this.store.submission(id, candidate.name);
          if (!submission) {
            submission = await agent(
              `${rules}
只调查一个主体。主要交付是尽可能完整的基础档案。优先核实公司名称及登记信息、官网、企业邮箱和电话、详细地址、主营业务及行业、规模与实际经营状态。和公司信息一起优先核实至少一位主要联系人的姓名、职位和公开工作邮箱或电话，尽量找齐两个渠道。
${contactFieldsTask}
按当地品牌和法人名分别检索，再沿协会、采购文件和公司签署的项目附件交叉查。官网未知时 website 及依据留空。职位时效未确认时保留姓名与来源，当前职位留空。优先找把人、岗位和工作渠道列在一起的来源，并留足时间查经营动态与采购。
网页调用尽量控制在 ${webSearchLimit()} 次之内，留足提交时间。画像：${JSON.stringify(input)}。候选：${JSON.stringify(candidate)}。输出客户档案，fact.quote 必须是来源正文连续原文。每条联系渠道独立一项，仅填一个邮箱、电话或官方联系页 URL。只在六类都实际调查后标 complete。assessmentQuotes 逐条复制 facts 中直接支撑评分理由的原文摘录，未评分时留空。根据证据标记 matched、pending 或 excluded。`,
              researchDossierSchema,
              signal,
              companyEvent,
              { ...options, thread: null, delegateCompany: true },
            );
            await this.store.archiveSubmission(id, candidate.name, submission);
          }
          await companyEvent("first_round_submitted", "首轮调查已交卷", null);
          await stage(`核对证据 · ${candidate.name}`);
          const pages = new Map<string, PublicPage>();
          const verify = (result: ResearchSubmission, urls?: string[]) =>
            verifyEvidence(
              this.store,
              id,
              validateDossier(
                prepareDossier({
                  ...result,
                  website: result.website || candidate.website,
                }),
              ),
              signal,
              result.assessmentQuotes,
              readPage,
              { pages, urls },
            );
          const first = submission;
          const dossier = (checked = retainResearchLeads(
            await verify(first),
            first,
            candidate,
          ));
          dossier.fieldAudit = auditContactFields(dossier, first.fieldReviews ?? {});
          if (dossier.match === "excluded") {
            await event("excluded", `筛除候选：${dossier.name}`, {
              candidateName: candidate.name,
              facts: dossier.facts,
              gaps: dossier.gaps,
            });
          } else {
            const urls = companySources(first, candidate);
            const reviewedPages = () =>
              new Set([...pages.keys()].map(reviewUrl));
            checked.sourceReviews = sourceReviews(urls, [], reviewedPages());
            try {
              await stage(`二次核查企业与联系字段 · ${candidate.name}`);
              let followup = await this.store.contactFollowup(
                id,
                candidate.name,
              );
              if (!followup) {
                followup = await agent(
                  `${rules}
你是第二位独立子代理。只对这家公司逐字段核实和补查。首轮已找到的逐项核对原文，首轮缺失和待核的优先换入口深查。
${contactFieldsTask}
打开网页或 PDF 正文，沿联系页、采购文件附件、发布方公告和负责人资料追查。遇到读取失败时，找精确联系卡、官方岗位页或同一发布方的合法公开版本。历史职务与专业名录只作线索，现任职务须独立核实。公开工作邮箱只核实原文和归属，禁止发信或测试投递。reviews 对首轮每个网址标 read、blocked 或 unchecked，只看到搜索摘要时不能标 read。detail 简述实际查到的字段或失败原因。
优先查已知人名＋公司名＋当地语言的采购、设备、厂务或运营职务，再用官网团队名录、项目业主附件、投标签字和当地行业协会交叉确认。首位负责人无公开工作直联时查同公司其他有相关职责的人。按原文可证明的归属写工作邮箱或电话；分机和采购、商务部门电话列为企业业务渠道，继续补缺失的官网、企业邮箱、地址和有出处的公司事实。官网先复用已读页脚、网站法律声明和集团明确指向该法人的分支原文，必要时以对应法人及网址同列的正式登记交叉核对。将实际支撑归属的页面和连续摘录写入 websiteEvidence，集团品牌、同域或目录名单不能单独证明归属。网页为长 PDF 时给出 #page=N。只输出新增或补证的记录，事实需要连续原文，新增公司事实的 claim 用「补查：」开头，员工人数、成立时间仍用原有前缀。缺项可空，未知官网及依据均留空。工具预算约 ${webSearchLimit()} 次，保留交付时间。
补查若取得影响开发价值的新经营或采购证据（含撤标、改由他方采购），结合首轮已核事实提出完整 reassessment，允许升分、降分或转待核。assessmentQuotes 逐条原样引用两轮事实，至少一条是新增商业证据。仅补到联系方式或没有新商业依据时填 null。首轮判断及已核事实 ${JSON.stringify({ match: dossier.match, score: dossier.score, opportunity: dossier.opportunity, facts: dossier.facts.filter((f) => f.kind === "fact") })}。
任务条件 ${JSON.stringify(input)}。应逐一查阅的网址 ${JSON.stringify(urls)}。目标主体 ${JSON.stringify({ name: first.name, aliases: first.aliases, city: first.city })}。首轮逐字段回执和执行器状态 ${JSON.stringify(dossier.fieldAudit)}。已核档案 ${JSON.stringify({ people: dossier.people, contacts: dossier.contacts, website: dossier.website, websiteEvidence: dossier.websiteEvidence, addresses: dossier.addresses, business: dossier.business, procurementRole: dossier.procurementRole })}。初查待核线索及缺项 ${JSON.stringify({ people: dossier.unverifiedPeople, contacts: dossier.unverifiedContacts, website: dossier.unverifiedWebsite, addresses: dossier.unverifiedAddresses, gaps: dossier.gaps.map(({ category, detail, status }) => ({ category, detail, status })) })}。`,
                  contactFollowupSchema,
                  signal,
                  (kind, message, data) =>
                    companyEvent(kind, `二次核查 · ${message}`, data),
                  { ...options, thread: null, delegateCompany: true },
                );
                await this.store.archiveContactFollowup(
                  id,
                  candidate.name,
                  followup,
                );
              }
              checked.sourceReviews = sourceReviews(
                urls,
                followup.reviews,
                reviewedPages(),
              );
              const merged = mergeContactFollowup(first, dossier, followup);
              await stage(`核对补查证据 · ${candidate.name}`);
              const verified = await verify(merged, urls);
              const firstWebsite = first.website || candidate.website;
              if (!verified.website && firstWebsite && merged.website !== firstWebsite) {
                const originalWebsite = { ...verified, website: firstWebsite, websiteEvidence: first.websiteEvidence, gaps: [] };
                if (reconcileWebsite(originalWebsite, pages)) {
                  verified.website = originalWebsite.website;
                  verified.websiteEvidence = originalWebsite.websiteEvidence;
                  delete verified.unverifiedWebsite;
                }
              }
              checked = retainResearchLeads(
                reassessFollowup(
                  dossier,
                  verified,
                  merged,
                  followup.reassessment,
                  pages,
                ),
                merged,
                candidate,
              );
              checked.fieldAudit = auditContactFields(
                checked,
                first.fieldReviews ?? {},
                followup.fieldReviews ?? {},
              );
              if (
                !checked.website &&
                !checked.unverifiedWebsite &&
                dossier.unverifiedWebsite
              )
                checked.unverifiedWebsite = dossier.unverifiedWebsite;
              checked.sourceReviews = sourceReviews(
                urls,
                followup.reviews,
                reviewedPages(),
              );
              await companyEvent(
                "source_review",
                `二次核查已回传 ${checked.sourceReviews.filter((r) => r.outcome === "read").length}/${urls.length} 个网址阅读记录`,
                {
                  read: checked.sourceReviews.filter(
                    (r) => r.outcome === "read",
                  ).length,
                  count: urls.length,
                  checkedByExecutor: checked.sourceReviews.filter(
                    (r) => r.checkedByExecutor,
                  ).length,
                },
              );
            } catch (error) {
              hadErrors = true;
              await companyEvent(
                "source_review_error",
                "二次核查未完成，保留已核资料",
                { error: String(error) },
              );
            }
            await saveDossier(checked);
            signal.throwIfAborted();
          }
          done.push(candidate.name);
          await saveCheckpoint();
        } catch (e) {
          hadErrors = true;
          await event("customer_error", `该候选调查未完成：${candidate.name}`, {
            error: String(e),
          });
          if (!done.includes(candidate.name)) {
            const persisted = (await this.store.cards(id)) as {
              dossier: { name: string };
            }[];
            if (
              !persisted.some(
                (card) =>
                  card.dossier.name === (submission?.name || candidate.name),
              )
            )
              await preserveCandidate(candidate, submission);
          }
          if (signal.aborted) throw e;
        }
      };
      const queue = companyQueue(
        done,
        researchCompany,
        signal,
        this.companyConcurrency,
      );
      queue.submit(discovery?.candidates || []);
      try {
        if (
          !discovery ||
          (checkpoint.discoveryProgress &&
            !checkpoint.discoveryProgress.complete)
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
      const progress = researchProgress(
        (await this.store.events(id)) as Parameters<typeof researchProgress>[0],
        cards,
      );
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
        `已保存 ${cards.length} 家，匹配 ${matchedCount} 家，匹配待核 ${pending} 家。首轮交卷 ${progress.firstSubmitted ?? 0} 家，二轮完成 ${progress.secondCompleted ?? 0} 家，档案证据有缺口 ${progress.evidence.dossiersWithGaps} 家。${progress.secondInterrupted.length ? `二轮未完成 ${progress.secondInterrupted.length} 家。` : ""}${progress.discoveryFailures ? `发现阶段异常批次 ${progress.discoveryFailures} 批。` : ""}${progress.investigationFailures ? `候选调查异常 ${progress.investigationFailures} 家。` : ""}覆盖：${discovery.coverage}。未查范围：${discovery.nextSteps.join("；")}`,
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
