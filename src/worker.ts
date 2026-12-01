import { agent, SearchLimitError, webSearchLimit } from "./agent";
import { candidatePriority, companyQueue, type Candidate } from "./historical-research/company-queue";
import { candidateReceiptKey } from "./company-queue";
import type { DiscoveryState } from "./discovery";
import { discoverHistoricalBatches } from "./historical-research/discovery";
import { historicalResearchRun } from "./historical-research/version";
import { retainResearchLeads } from "./historical-research/writeback";
import { enterpriseRating } from "./enterprise-rating";
import { projectRating } from "./project-rating";
import { uniqueEligibleDossiers } from "./company-identity";
import { isInventoryDiscovery } from "./inventory-discovery";
import { AgentPolicyError } from "./agent-policy";
import { AgentProcessExit, onlyAgentStartupNoise } from "./agent-exit";
import { retryUnsubmitted, transientAgentConnectionError } from "./agent-network";
import { DiscoveryReceiptError, legacyDiscoveryReceiptReason } from "./discovery-receipt";
import type { DisclosureCheck } from "./disclosures";
export { retainResearchLeads } from "./historical-research/writeback";
import {
  auditContactFields,
  companySources,
  mergeContactFollowup,
  reassessFollowup,
  reviewUrl,
  sourceReviews,
} from "./historical-research/contact-followup";
import {
  contactFollowupSchema,
  discoveryAgentSchema,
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
} from "./historical-research/evidence";
import type { Store } from "./store";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { z } from "zod";
import { researchProgress } from "./research-progress";
import { reconcileWebsite } from "./historical-research/website-evidence";

function retryableCompanyStage(error: unknown) {
  return error instanceof AgentProcessExit ||
    !(error instanceof AgentPolicyError || error instanceof SearchLimitError) && transientAgentConnectionError(error);
}

const skillName = "initiative-customer-explore";
// The archived CLI receipt for this discovery conversation confirms the
// rejected item was the public search tool, with no other tool involved.
const legacyPublicSearchConversation = "01a220c3-078b-7e10-874a-827cd6a49c19";
const skillDirectory = new URL(`../.agents/skills/${skillName}/`, import.meta.url);
const contactFieldsTask =
  "逐项查官网、企业或部门工作邮箱、实际地址、关键联系人姓名、当前任职、个人工作邮箱、个人工作电话。fieldReviews 的七个字段分别提交 outcome、detail 和真实查过的查询词或网址 attempts；个人邮箱和电话一项查到就提交一项。查到资料即填对应的 website/websiteEvidence、addresses、people 或 contacts，不只写在事实、分析、gaps 或回执里。找到但未证实的线索也写入对应结构并说明待核原因，带具体来源。每条证据给实际正文 URL，长文件记页码，连续原文写在 websiteEvidence、people 或对应 facts 中，保留所属法人、厂站、部门或个人。总机、统一邮箱与企业表单填 general/department，具名人员使用 person，禁止把公共渠道填入个人字段。";
const sourceTask =
  "先读覆盖多个字段的原文：企业年报、披露目录及原 PDF、官网联系/法律页、协会实名厂站。一次打开就分别回填官网归属、地址、人员及职位、明确所属的渠道、经营事件日期和规模。第二轮对已核资料沿用原文，优先追待核字段、原件受限和同项目新进展，仍按清单回传已知网址查阅结果。没有新证据价值的转发和同式搜索不重复。";
const projectTask = "用 projectSignals 分条填项目各厂址和设备包。同一家多个站或不同包分别列；quote 复制设备动作原文，location 与 equipment 尽量是原文中的短语，不混写推断、翻译或解释。项目号 projectId 有原文则填，scope 区分整站、主机、筒仓、除尘、自动化或其他。原件只有页头标法人时另填 entityQuote；发布日期及原文填 sourceDate、sourceDateQuote，与实际 eventDate 分开；未知留空。按首轮许可号或地块查同发布者的整份 PDF、可读原文或官方台账；不要试图绕过下载权限。印度 MPCB 的 Establish、Operate、Renewal 要分开。许可台账仅在该行能核对时复制 quote 为六段：许可编号 | 类型 | 申请日 | 台账结果日期 | 厂站及产能原文 | 法人/地址，projectId 保留许可编号，location 用同一行的准确厂址词。单份许可 PDF 可能在抬头列明申请方、地块和签发日，在表格列明设备或许可生产量，引用整份原件；许可不证明已采购或投产。巴西阿拉戈斯公报的申请条目保留官方公报 URL、协议号、同一条内主体、实际设备及厂址，刊载日期单列 sourceDate，申请、补办、获批和运行分开。交易所披露核发件法人及具体站点，只把明示已实际投产的站标 installed。仅在原文明确了设备包、邀约方、仍有效的 deadline 与实际提交邮箱、门户或响应地址时才报可回应；把提交原文包含在 quote。用项目与采购角色事实区分项目业主、EPC、联合体、实际签约买方及供料商，分别给原文。已授标、已装机或已确定租用的包单列，仍可能开放的不同包单列，禁止混填一个设备范围。nextQuestion 写一条足以改变是否报价的具体问题，例如尚未定标的设备包由联合体下单还是由业主另行采购。企业官网联系页、投资者披露或附件可让同一来源核对法人、企业渠道和项目联系人；具名职责可入档，部门邮箱及总机仍属公司。无信号提交空数组。";

const disclosureTask =
  "两轮都可提交 disclosures。只收确实打开并读过连续原文的字段，搜索摘要、猜测和条目串接不要提交。每条填 field（website 法人官网、brandWebsite 品牌官网、address、person、role 公开任职、workPhone、workEmail、office 企业渠道、business、size）、value（从原文逐字复制的值，网址可标准化）、subject（原文明确列出的目标法人/品牌名）、name（具名岗位或渠道的同一人）、purpose（明确的商务用途、地址范围或品牌说明）、date（原件日期未知留空）、sourceUrl（直接原文，必要时加页码）、quote（连续原文须同时出现所属主体和字段，具名渠道还须出现姓名及工作用途）、originalRead:true。长 PDF 可复制连续断行。首轮用 sourceReads 记录各直接网址是否实际读到原文，第二轮用 reviews。具名直联不能用总机、部门邮箱、隐私或专项渠道。若官网只能确认品牌，填 brandWebsite，法人关系单独待确认。历史岗位留作线索，当前岗位和工作渠道分别取证。企业初评依据在营相关业务及规模，用官网、年报或协会原文记录员工数、厂站数、经营地域或公开规模等级。";

export function researchTimeoutMs(minutes: number) {
  return Math.min(
    minutes * 60_000,
    Number(process.env.RESEARCH_TIMEOUT_SECONDS || 28800) * 1000,
  );
}

// Keep field-level provenance when a document could not be fetched or a quote
// did not establish attribution. These leads stay outside the verified fields.
export class Worker {
  busy = false;
  controller: AbortController | undefined;
  constructor(
    private store: Store,
    private thread?: string | null,
    private progress?: (message: string) => void,
    private deadline?: number,
    private companyConcurrency?: number,
    private runAgent: typeof agent = agent,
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
    const timeLimit = timeRemaining > 0 ? AbortSignal.timeout(timeRemaining) :
      AbortSignal.abort(new DOMException("任务时限已到", "TimeoutError"));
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
    let latestBatch = Number(run.checkpoint?.discoveryProgress?.batchesDone ?? 0);
    try {
      if (run.cancel_requested) this.controller.abort();
      signal.throwIfAborted();
      const reference = await readFile(
        new URL("references/research-rules.md", skillDirectory),
        "utf8",
      );
      const skill = await readFile(new URL("SKILL.md", skillDirectory), "utf8");
      await event("research_version", "调查版本：2026-11-27 巴西任务", { referenceRunId: historicalResearchRun });
      await event("skill", `已加载项目 Skill ${skillName}`, {
        sha256: createHash("sha256")
          .update(skill)
          .update(reference)
          .digest("hex"),
      });
      const guidance = `外部调度程序负责队列、写库和交付。执行分配的当前阶段，不调用脚本。公司背调由主代理派发给原生子代理，背调子代理只负责其分配的公司。\n${skill}\n${reference}`;
      const baseRules = input.type
        ? guidance
        : `${guidance}\n本任务允许客户类型留空。依据目标国家或地区、设备或产品及补充条件，判断具备采购、部署或使用该产品场景的企业类型，选取有依据的多种客群进行检索，并在调查中说明企业与产品的匹配理由。`;
      const scope = isInventoryDiscovery(input)
        ? "\n本次提交明确限定企业盘点。按用户条件调查生产、经营、规模、地址和公开工作联系资料。以上通用规则及下述步骤中涉及设备预算、询价、设备买方的查找只适用于采购任务，本次跳过。"
        : "";
      const rules = baseRules + scope;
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
      const done: string[] = [...(checkpoint.done || [])];
      const policySkipped: string[] = [...(checkpoint.policySkipped || [])];
      const terminalExclusions = new Set<string>();
      if (done.length) {
        for (const entry of await this.store.events(id)) {
          const payload = entry.payload as { candidateKey?: string } | undefined;
          if (entry.kind === "excluded" && payload?.candidateKey && done.includes(payload.candidateKey))
            terminalExclusions.add(payload.candidateKey);
        }
      }
      // Write discovery and company progress together, in creation order.
      let checkpointWrite = Promise.resolve();
      const saveCheckpoint = () => {
        const snapshot = { ...checkpoint, done: [...done], policySkipped: [...policySkipped] };
        const write = checkpointWrite.then(() =>
          this.store.checkpoint(id, snapshot),
        );
        checkpointWrite = write.catch(() => {});
        return write;
      };
      const previousDiscovery = checkpoint.discoveryProgress;
      if (run.resume_count > (checkpoint.resumedDiscoveryGeneration ?? 0) &&
          ["error", "receipt", "connection"].includes(previousDiscovery?.stopReason)) {
        const events = previousDiscovery.stopReason === "error"
          ? await this.store.events(id) as { kind: string; payload?: { error?: string; threadId?: string } }[] : [];
        const failureIndex = events.findLastIndex(e => e.kind === "discovery_attempt_error");
        const lastFailure = events[failureIndex]?.payload?.error;
        const legacyReceipt = legacyDiscoveryReceiptReason(lastFailure) ??
          (lastFailure?.startsWith("Error: ") && !!lastFailure.slice(7).trim() && onlyAgentStartupNoise(lastFailure.slice(7)) &&
            events.slice(0, failureIndex).findLast(e => e.kind === "codex" && e.payload?.threadId)
            ? "process_exit" : undefined);
        if (["receipt", "connection"].includes(previousDiscovery.stopReason) || legacyReceipt) {
          checkpoint = { ...checkpoint, resumedDiscoveryGeneration: run.resume_count,
            discoveryProgress: { ...previousDiscovery, stopReason: undefined, consecutiveFailures: 0,
              consecutiveReceiptFailures: legacyReceipt || previousDiscovery.stopReason === "receipt" ? 1 : 0, complete: false } };
          await saveCheckpoint();
          await event("discovery_checkpoint_recovery", "继续可恢复的发现断点，从下一方向开始，保留已有档案", {
            previousBatch: previousDiscovery.batchesDone, reason: legacyReceipt ?? previousDiscovery.stopReason,
          });
        } else if (!checkpoint.locationSchemaRecovered && previousDiscovery.batchesDone === 1 &&
            discovery?.candidates.length === 0 && discovery.queries.length === 0 && !done.length &&
            lastFailure?.includes("invalid_json_schema") && lastFailure.includes("Missing 'location'")) {
          const { discovery: _empty, discoveryProgress: _rejected, ...preserved } = checkpoint;
          checkpoint = { ...preserved, locationSchemaRecovered: true };
          discovery = undefined;
          latestBatch = 0;
          await saveCheckpoint();
          await event("discovery_schema_recovery", "首批在检索前被输出格式拒绝，按修复后的格式从首批重新开始");
        } else if (!checkpoint.publicSearchRecovered && process.env.RESEARCH_FILTERED_PUBLIC !== "1" &&
            previousDiscovery.batchesDone === 17 && previousDiscovery.remainingDirections?.length &&
            lastFailure === "Error: 执行端试图使用未授权工具" &&
            events.slice(0, failureIndex).findLast(e => e.kind === "codex" && e.payload?.threadId)
              ?.payload?.threadId === legacyPublicSearchConversation) {
          checkpoint = { ...checkpoint, publicSearchRecovered: true,
            discoveryProgress: { ...previousDiscovery, stopReason: undefined, consecutiveFailures: 0, complete: false } };
          await saveCheckpoint();
          await event("discovery_tool_recovery", "第 17 批的公开检索已确认是误拦，保留缺口和已交付档案，从下一独立方向继续");
        }
      }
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
                projectRating: projectRating(undefined),
                enterpriseRating: { grade: "C1", reason: "发现阶段尚无可评的业务与规模依据", sources: [] },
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
        const receiptKey = candidateReceiptKey(candidate);
        const gaps = new Map<string, DisclosureCheck>();
        const rejected = (check: DisclosureCheck) => gaps.set(JSON.stringify(check), check);
        let submission: ResearchSubmission | undefined;
        let checked: Dossier | undefined;
        const companyEvent = async (
          kind: string,
          message: string,
          data?: unknown,
        ) => {
          await event(kind, `${candidate.name} · ${message}`, {
            company: candidate.name,
            candidateKey: receiptKey,
            data,
          });
        };
        const saveDossier = async (dossier: Dossier) => {
          dossier.projectRating = projectRating(dossier);
          dossier.enterpriseRating = enterpriseRating(dossier);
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
          const firstRound = await retryUnsubmitted({
            read: () => this.store.submission(id, receiptKey),
            signal,
            retryable: retryableCompanyStage,
            onRetry: async (attempt, error) => companyEvent("company_network_retry",
              "首轮暂时中断，等待后重试", { attempt, error: String(error) }),
            submit: () => this.runAgent(
              `${rules}
只调查一个主体。主要交付是尽可能完整的基础档案。优先核实公司名称及登记信息、官网、企业邮箱和电话、详细地址、主营业务及行业、规模与实际经营状态。和公司信息一起优先核实至少一位主要联系人的姓名、职位和公开工作邮箱或电话，尽量找齐两个渠道。
${contactFieldsTask}
${sourceTask}
${disclosureTask}
${projectTask}
按当地品牌和法人名分别检索，再沿协会、采购文件和公司签署的项目附件交叉查。官网未知时 website 及依据留空。职位时效未确认时保留姓名与来源，当前职位留空。优先找把人、岗位和工作渠道列在一起的来源，并留足时间查经营动态与采购。
网页调用尽量控制在 ${webSearchLimit()} 次之内，留足提交时间。画像：${JSON.stringify(input)}。候选：${JSON.stringify(candidate)}。输出客户档案，fact.quote 必须是来源正文连续原文。每条联系渠道独立一项，仅填一个邮箱、电话或官方联系页 URL。只在六类都实际调查后标 complete。assessmentQuotes 逐条复制 facts 中直接支撑评分理由的原文摘录，未评分时留空。根据证据标记 matched、pending 或 excluded。`,
              researchDossierSchema,
              signal,
              companyEvent,
              { ...options, thread: null, delegateCompany: true },
            ),
          });
          submission = firstRound.value;
          if (firstRound.fresh) await this.store.archiveSubmission(id, receiptKey, submission, candidate.name);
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
              { pages, urls: [...(urls ?? []), ...(result.disclosures ?? []).map(item => item.sourceUrl)] },
            );
          const first = submission;
          const dossier = (checked = retainResearchLeads(
            await verify(first),
            first,
            candidate,
            pages,
            rejected,
          ));
          dossier.fieldAudit = auditContactFields(dossier, first.fieldReviews ?? {});
          let complete = dossier.match === "excluded";
          if (dossier.match === "excluded") {
            await event("excluded", `筛除候选：${dossier.name}`, {
              candidateName: candidate.name,
              candidateKey: receiptKey,
              facts: dossier.facts,
              gaps: dossier.gaps,
              dossier,
            });
            terminalExclusions.add(receiptKey);
          } else {
            const urls = companySources(first, candidate);
            const reviewedPages = () =>
              new Set([...pages.keys()].map(reviewUrl));
            checked.sourceReviews = sourceReviews(urls, [], reviewedPages());
            try {
              await stage(`二次核查企业与联系字段 · ${candidate.name}`);
              let followup = await this.store.contactFollowup(
                id,
                receiptKey,
              );
              let interrupted: SearchLimitError | undefined;
              if (!followup) {
                try {
                  const retry = await retryUnsubmitted({
                    read: async () => (await this.store.contactFollowup(id, receiptKey)) ?? undefined,
                    retryable: retryableCompanyStage,
                    signal,
                    delays: [3500],
                    onRetry: async (attempt, error) => companyEvent("company_followup_retry",
                      "二轮交卷前中断，等待后重试", {attempt, error: String(error)}),
                    submit: () => this.runAgent(
                  `${rules}
你是第二位独立子代理。只对这家公司逐字段核实和补查。首轮已找到的逐项核对原文，首轮缺失和待核的优先换入口深查。
${contactFieldsTask}
${sourceTask}
${disclosureTask}
${projectTask}
首轮项目及范围 ${JSON.stringify({ verified: dossier.projectSignals, pending: dossier.unverifiedProjectSignals, priority: dossier.purchaseAssessment })}。优先复核最值得推进的项目现状、实际买方和哪个包可能仍开放；核对最新许可、装机、授标、终止、租赁、调拨和自用证据，缺口给一个能影响报价的问题。依首轮原文与新增关键词检索，不重复已扎实的路径。
打开网页或 PDF 正文，沿联系页、采购文件附件、发布方公告和负责人资料追查。遇到读取失败时，找精确联系卡、官方岗位页或同一发布方的合法公开版本。历史职务与专业名录只作线索，现任职务须独立核实。公开工作邮箱只核实原文和归属，禁止发信或测试投递。reviews 对首轮每个网址标 read、blocked 或 unchecked，只看到搜索摘要时不能标 read。detail 简述实际查到的字段或失败原因。
优先查已知人名＋公司名＋当地语言的采购、设备、厂务或运营职务，再用官网团队名录、项目业主附件、投标签字和当地行业协会交叉确认。首位负责人无公开工作直联时查同公司其他有相关职责的人。按原文可证明的归属写工作邮箱或电话；分机和采购、商务部门电话列为企业业务渠道，继续补缺失的官网、企业邮箱、地址和有出处的公司事实。官网先复用已读页脚、网站法律声明和集团明确指向该法人的分支原文，必要时以对应法人及网址同列的正式登记交叉核对。将实际支撑归属的页面和连续摘录写入 websiteEvidence，集团品牌、同域或目录名单不能单独证明归属。网页为长 PDF 时给出 #page=N。只输出新增或补证的记录，事实需要连续原文，新增公司事实的 claim 用「补查：」开头，员工人数、成立时间仍用原有前缀。缺项可空，未知官网及依据均留空。工具预算约 ${webSearchLimit()} 次，保留交付时间。
补查若取得影响开发价值的新经营或采购证据（含撤标、改由他方采购），结合首轮已核事实提出完整 reassessment，允许升分、降分或转待核。assessmentQuotes 逐条原样引用两轮事实，至少一条是新增商业证据。仅补到联系方式或没有新商业依据时填 null。首轮判断及已核事实 ${JSON.stringify({ match: dossier.match, score: dossier.score, opportunity: dossier.opportunity, facts: dossier.facts.filter((f) => f.kind === "fact") })}。
任务条件 ${JSON.stringify(input)}。应逐一查阅的网址 ${JSON.stringify(urls)}。目标主体 ${JSON.stringify({ name: first.name, aliases: first.aliases, city: first.city })}。首轮逐字段回执和执行器状态 ${JSON.stringify(dossier.fieldAudit)}。已核档案 ${JSON.stringify({ people: dossier.people, contacts: dossier.contacts, website: dossier.website, websiteEvidence: dossier.websiteEvidence, addresses: dossier.addresses, business: dossier.business, procurementRole: dossier.procurementRole })}。初查待核线索及缺项 ${JSON.stringify({ people: dossier.unverifiedPeople, contacts: dossier.unverifiedContacts, website: dossier.unverifiedWebsite, addresses: dossier.unverifiedAddresses, gaps: dossier.gaps.map(({ category, detail, status }) => ({ category, detail, status })) })}。`,
                  contactFollowupSchema,
                  signal,
                  (kind, message, data) =>
                    companyEvent(kind, `二次核查 · ${message}`, data),
                  { ...options, thread: null, delegateCompany: true, retainCompanyCheckpoint: true },
                    ),
                  });
                  followup = retry.value;
                  if (retry.fresh) await this.store.archiveContactFollowup(id, receiptKey, followup);
                } catch (error) {
                  if (!(error instanceof SearchLimitError)) throw error;
                  const partial = contactFollowupSchema.safeParse(error.partial);
                  if (!partial.success) throw error;
                  interrupted = error;
                  followup = { ...partial.data, reassessment: null };
                }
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
                pages,
                rejected,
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
              if (interrupted) {
                hadErrors = true;
                await companyEvent("source_review_error", "二轮超限，已保存核验后的进度回执", { error: String(interrupted) });
              }
              else await companyEvent(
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
              complete = !interrupted;
            } catch (error) {
              hadErrors = true;
              if (error instanceof AgentPolicyError) {
                policySkipped.push(receiptKey);
                await saveCheckpoint();
              }
              await companyEvent(
                "source_review_error",
                "二次核查未完成，保留已核资料",
                { error: String(error) },
              );
            }
            if (gaps.size)
              await companyEvent("field_evidence_gap", "字段出处和归属核查记录", [...gaps.values()].slice(0, 60));
            await saveDossier(checked);
            signal.throwIfAborted();
          }
          if (complete) {
            done.push(receiptKey);
            await saveCheckpoint();
          }
        } catch (e) {
          hadErrors = true;
          await event("customer_error", `该候选调查未完成：${candidate.name}`, {
            error: String(e),
          });
          if (!done.includes(receiptKey)) {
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
          if (e instanceof AgentPolicyError) {
            policySkipped.push(receiptKey);
            await saveCheckpoint();
          }
          if (signal.aborted) throw e;
        }
      };
      const queue = companyQueue(
        [...done, ...policySkipped],
        researchCompany,
        signal,
        this.companyConcurrency,
      );
      queue.submit(discovery?.candidates || []);
      const remainingTarget = async (candidates: readonly Candidate[]) => {
        const possible = new Set(candidates.map(candidateReceiptKey)
          .filter(key => !terminalExclusions.has(key))).size;
        // Every queued or in-flight candidate reserves one place until its
        // identity is known. An archived first-round exclusion cannot fill it.
        if (possible < input.target) return input.target - possible;
        await queue.drain();
        const cards = await this.store.cards(id) as { dossier: Dossier }[];
        return Math.max(0, input.target - uniqueEligibleDossiers(cards.map(card => card.dossier)).length);
      };
      try {
        if (
          !discovery ||
          (checkpoint.discoveryProgress &&
            !checkpoint.discoveryProgress.complete &&
            !checkpoint.discoveryProgress.stopReason) ||
          (checkpoint.discoveryProgress?.stopReason === "target" && await remainingTarget(discovery.candidates) > 0)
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
            const { discovery, ...progress } = state;
            latestBatch = progress.batchesDone;
            checkpoint = {
              ...checkpoint,
              discovery,
              discoveryProgress: { ...progress, complete },
            };
            await saveCheckpoint();
            queue.submit(state.discovery.candidates);
          };
          const outcome = await discoverHistoricalBatches({
            limit: candidateLimit,
            target: input.target,
            remainingTarget,
            signal,
            previous:
              discovery && checkpoint.discoveryProgress
                ? { discovery, ...checkpoint.discoveryProgress }
                : undefined,
            onRetry: async (batch, attempt) =>
              event("discovery_retry", `第 ${batch} 批连接异常，正在进行第 ${attempt} 次有限重试`, { batch, attempt }),
            search: async ({ batch, batchCount, limit, retry, previous, supplemental, uncoveredBatches, rotate }) => {
              const budget = retry
                ? Math.max(1, Math.floor(softBudget / 2))
                : softBudget;
              const batchLabel = supplemental ? `按缺口补查第 ${batch} 批` : `第 ${batch}/${batchCount} 批`;
              await stage(`多方向发现 · ${batchLabel}${retry ? "（缩小范围重试）" : ""}`);
              try {
                const found = await this.runAgent(
                  `${rules}\n只完成${batchLabel}候选发现。条件：${JSON.stringify(input)}。历史方向：${JSON.stringify(scopes.rows)}。已有档案：${JSON.stringify(existingNames)}。本轮已发现：${JSON.stringify(previous.candidates.map(c=>c.name))}。已覆盖：${previous.coverage.slice(-3000)}。可继续：${JSON.stringify(previous.nextSteps.slice(-8))}。前面未完成批次：${JSON.stringify(uncoveredBatches)}。如前一批连接重试已结束，先查独立区域或其他原始来源，并保留未读的具体缺口。为本批组合区域、客群、项目动作、当地语词和一手来源，优先近12个月，必要时查近24个月及更早历史；用户指定时间优先。首批先找能反查合同或投资披露的设备选型、设备预算、采购包和实际采购责任方，再找建设扩产或环评。工程量清单、投标资格和成品混凝土采购都要反查设备是否由获标者实际负责；名录仅导向厂站原文。后续常规批从已查覆盖和 nextSteps 选一项尚未验证的具体区域、业主包件或公告编号，记录查过的原件与真正缺口，保留无项目的真实运营候选。每条具名项目候选用 lead 写 kind（open/investment/permit）、原文网址 sourceUrl、具体厂址 location、设备动作 action 和可复核的连续 quote；一般经营、只有摘要、原文打不开或无法落实厂址的填 lead=null。lead 只用于深查排队，不是核实结果。另一条路线从厂站、企业披露、协会追具名项目。转发沿原件，遇新项目名、地块、法人或设备厂家就换词追查。coverage 写实际组合、入口和限制。nextSteps 留当轮结束后仍可查的具体区域、编号或包件，已收口的移出，后续批次避免重复。最多返回 ${limit} 家，mode=refresh 复核已有企业，mode=discover 优先新企业。网页查询和打开合计尽量控制在 ${budget} 次，按实交卷，不在发现阶段逐家深查。` + " 每家候选返回 location 字符串，能区分同名法人时填有依据的地点，其他填空。" +
                  (rotate ? " 连续批次暂无新增，请查用户范围内尚未覆盖的地区或一手来源。" : ""),
                  discoveryAgentSchema,
                  signal,
                  event,
                  options,
                );
                if (!found.queries.some((query) => query.trim()))
                  throw new DiscoveryReceiptError("no_queries");
                return found;
              } catch (error) {
                if (error instanceof AgentPolicyError) {
                  await event("discovery_policy_rejected", `第 ${batch} 批输入遭平台拒绝，保留已完成结果`, {
                    batch, reason: "policy_invalid_prompt",
                  });
                } else if (error instanceof SearchLimitError) {
                  await event(
                    "discovery_limit",
                    retry
                      ? `第 ${batch} 批重试仍触及网页调用限制，保留其他批次线索`
                      : `第 ${batch} 批触及网页调用限制，将缩小范围重试`,
                  );
                } else if (!signal.aborted) {
                  await event("discovery_attempt_error", `第 ${batch} 批本次调用未完成`, {
                    error: String(error).slice(0, 1600),
                  });
                }
                throw error;
              }
            },
            save: async (state) => {
              await saveDiscovery(state, false);
              await event(
                "discovery",
                `第 ${state.batchesDone} 批${state.uncoveredBatches?.includes(state.batchesDone) ? "未完成" : "已交卷"}，累计发现 ${state.discovery.candidates.length} 家候选`,
                {
                  count: state.discovery.candidates.length,
                  failedBatches: state.failedBatches,
                  priorityLeads: state.discovery.candidates.filter((candidate) => candidatePriority(candidate) > 0).length,
                },
              );
            },
          });
          discovery = outcome.discovery;
          await saveDiscovery(outcome, outcome.failedBatches === 0);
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
      signal.throwIfAborted();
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
      const discoveryStatus = checkpoint.discoveryProgress as (DiscoveryState & { complete?: boolean }) | undefined;
      const stop = discoveryStatus?.stopReason;
      const discoveryNote = stop ? {
        target: "已达到去重入档目标",
        coverage: "已查完本轮可证明独立的后续方向",
        no_progress: "历史调查流程连续批次未取得结果",
        connection: "连续批次连接异常，有限重试后仍未恢复",
        receipt: "连续批次未获得合格回执，已保留可续查的断点",
        error: "发现阶段遇到不可重试错误",
        policy: "平台拒绝批次，当前无法确认下一方向独立，已保留交付",
      }[stop] : "";
      const candidateCount = discovery?.candidates.length ?? 0;
      const eligible = progress.eligible;
      const belowTarget = eligible < input.target;
      const uncovered = discoveryStatus?.uncoveredBatches ?? [];
      const policyBatches = discoveryStatus?.policyBatches ?? [];
      const discoverySummary = `发现 ${candidateCount} 个候选，去重计入目标 ${eligible}/${input.target} 家，${discoveryNote || "按已存档进度交付"}。${uncovered.length ? `未完成批次：${uncovered.join("、")}。` : ""}${policyBatches.length ? `平台拒绝批次：${policyBatches.join("、")}。` : ""}`;
      await this.store.finish(
        id,
        hadErrors && !cards.length
          ? "failed"
          : hadErrors ||
              belowTarget || pending ||
              cards.some((c) => c.dossier.depth !== "complete")
            ? "partial"
            : "completed",
        `${discoverySummary}已保存 ${cards.length} 家，匹配 ${matchedCount} 家，匹配待核 ${pending} 家。首轮交卷 ${progress.firstSubmitted ?? 0} 家，二轮完成 ${progress.secondCompleted ?? 0} 家，档案证据有缺口 ${progress.evidence.dossiersWithGaps} 家。${progress.secondInterrupted.length ? `二轮未完成 ${progress.secondInterrupted.length} 家。` : ""}${progress.discoveryFailures ? `发现阶段异常批次 ${progress.discoveryFailures} 批。` : ""}${progress.investigationFailures ? `候选调查异常 ${progress.investigationFailures} 家。` : ""}覆盖：${discovery?.coverage || "尚无已完成调查回执"}。未查范围：${(discoveryStatus?.remainingDirections ?? discovery?.nextSteps ?? []).join("；") || "未记录具体方向"}`,
      );
    } catch (e) {
      const stoppedRun = await this.store.run(id);
      const wasCancelled = stoppedRun.cancel_requested;
      if (this.controller.signal.aborted && !wasCancelled && !timeLimit.aborted) {
        await stage("等待从检查点恢复");
        return;
      }
      const found = stoppedRun.checkpoint?.discovery?.candidates?.length ?? 0;
      const discoveryProgress = stoppedRun.checkpoint?.discoveryProgress;
      const uncovered = discoveryProgress?.uncoveredBatches ?? [];
      const resumeAt = (discoveryProgress?.complete ? "" : `发现阶段保留到第 ${latestBatch} 批，后续批次未查完。`)
        + (uncovered.length ? `已记录的未完成批次：${uncovered.join("、")}。` : "");
      await this.store.finish(
        id,
        wasCancelled
          ? "cancelled"
          : saved || (await this.store.cards(id)).length
            ? "partial"
            : "failed",
        `${wasCancelled ? "用户取消任务。" : timeLimit.aborted ? "本轮已达到设定时限。" : String(e).slice(0, 1000)}发现 ${found} 个候选，去重计入目标 ${uniqueEligibleDossiers((await this.store.cards(id) as { dossier: Dossier }[]).map(card => card.dossier)).length}/${input.target} 家，保留已保存结果。${resumeAt}`,
      );
    } finally {
      clearInterval(cancelled);
      this.controller = undefined;
    }
  }
}
