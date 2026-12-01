import { z } from "zod";

export const inputSchema = z.object({
  country: z.string().trim().min(2).max(180),
  type: z.string().trim().max(300).default(""),
  product: z.string().trim().min(2).max(500),
  notes: z.string().max(3000).default(""),
  mode: z.enum(["discover", "refresh"]).default("discover"),
  target: z.number().int().min(1).max(200).default(100),
  minutes: z.number().int().min(2).max(480).default(120),
});
export type ResearchInput = z.infer<typeof inputSchema>;
const text = z.string();
const personEvidence = z.object({
  name: text,
  role: text,
  sourceUrl: text,
  quote: text,
});
const websiteEvidence = z.object({ sourceUrl: text, quote: text });
export const disclosure = z.object({
  field: z.enum(["website", "brandWebsite", "address", "person", "role", "workPhone", "workEmail", "office", "business", "size"]),
  value: text,
  subject: text,
  name: text,
  purpose: text,
  date: text,
  sourceUrl: text,
  quote: text,
  originalRead: z.literal(true),
  scope: z.literal("brand").optional(),
});
export type Disclosure = z.infer<typeof disclosure>;
const sourceReview = z.object({
  url: text,
  outcome: z.enum(["read", "blocked", "unchecked"]),
  detail: text,
});
export const contactFields = [
  "官网", "企业邮箱", "地址", "联系人姓名", "现任职位", "个人工作邮箱", "个人工作电话",
] as const;
const fieldReview = z.object({
  outcome: z.enum(["找到线索", "已查未找到", "来源受限", "未完成"]),
  detail: text,
  attempts: z.array(text),
});
export const fieldReviews = z.object(
  Object.fromEntries(contactFields.map((field) => [field, fieldReview])) as Record<
    (typeof contactFields)[number],
    typeof fieldReview
  >,
);
const opportunityBasis = z
  .object({
    sourceUrl: text,
    projectQuote: text,
    dateQuote: text,
    buyer: text,
    action: text,
    asset: text,
    kind: z.enum(["open_procurement", "approved_investment"]),
  })
  .nullable();
const projectSignal = z.object({
  project: text,
  projectId: text.optional(),
  location: text,
  scope: z.enum(["whole_plant", "mixing", "silos", "dust_collection", "automation", "other"]),
  equipment: text,
  buyer: text,
  stage: z.enum(["open", "investment", "permit", "installed", "awarded", "cancelled", "rental", "transfer", "closed"]),
  eventDate: text,
  sourceDate: text.optional(),
  sourceDateQuote: text.optional(),
  entityQuote: text.optional(),
  evidenceStatus: z.enum(["establishment_consent", "operation_consent",
    "installation_application", "installation_regularization"]).optional(),
  verificationNote: text.optional(),
  responseRoute: text.optional(),
  deadline: text,
  sourceUrl: text,
  quote: text,
  nextQuestion: text,
});
export type ProjectSignal = z.infer<typeof projectSignal>;
export const categories = [
  "主体与地点",
  "业务与设备场景",
  "体量与设施",
  "相关业务活跃",
  "项目与采购角色",
  "联系渠道",
] as const;
export const dossierSchema = z.object({
  name: text,
  aliases: z.array(text),
  country: text,
  city: text,
  website: text,
  identityEvidence: text,
  business: text,
  fit: text,
  match: z.enum(["matched", "pending", "excluded"]),
  depth: z.enum(["complete", "incomplete"]),
  addresses: z.array(z.object({ type: text, address: text, sourceUrl: text })),
  contacts: z.array(
    z.object({
      name: text,
      role: text,
      channel: text,
      kind: z.enum(["person", "department", "general"]),
      sourceUrl: text,
      status: text,
    }),
  ),
  size: text,
  activity: text,
  lastActivityDate: text,
  procurementRole: text,
  opportunity: text,
  score: z.number().int().min(0).max(9).nullable(),
  grade: z.enum(["优先开发", "常规开发", "观察", "待评估"]),
  reasons: z.array(text),
  tags: z.array(text),
  suggestion: text,
  facts: z.array(
    z.object({
      category: z.enum(categories),
      claim: text,
      kind: z.enum(["fact", "inference"]),
      sourceUrl: text,
      quote: text,
      eventDate: text,
    }),
  ),
  gaps: z.array(
    z.object({
      category: z.enum(categories),
      status: z.enum([
        "未调查",
        "已查未找到",
        "来源受限",
        "信息冲突",
        "待更新",
      ]),
      detail: text,
      attempts: z.array(text),
    }),
  ),
  projectSignals: z.array(projectSignal).optional(),
});
const persistedDossierSchema = dossierSchema.extend({
  disclosures: z.array(disclosure).optional(),
  enterpriseRating: z.object({
    grade: z.enum(["AA", "A", "B", "C", "C1"]),
    reason: text,
    sources: z.array(text),
  }).optional(),
  projectRating: z.object({
    version: z.literal(1),
    grade: z.enum(["AA", "A", "B", "C", "C1", "未评级"]),
    value: z.number().int().min(0).max(100).nullable(),
    confidence: z.number().int().min(0).max(100).nullable(),
    valueReason: text,
    confidenceReason: text,
  }).optional(),
  unverifiedProjectSignals: z.array(projectSignal).optional(),
  purchaseAssessment: z.object({
    category: z.enum(["open", "project", "observation", "excluded"]),
    score: z.number().int().min(0).max(9).nullable(),
    focus: projectSignal.nullable(),
    explanation: text,
  }).optional(),
  candidateName: text.optional(),
  candidateNames: z.array(text).optional(),
  otherWebsites: z.array(websiteEvidence.extend({ url: text })).optional(),
  sourceReviews: z
    .array(
      sourceReview.extend({
        checkedByExecutor: z.boolean(),
      }),
    )
    .optional(),
  opportunityBasis: opportunityBasis.optional(),
  people: z.array(personEvidence).optional(),
  websiteEvidence: websiteEvidence.optional(),
  unverifiedPeople: z.array(personEvidence).optional(),
  unverifiedContacts: dossierSchema.shape.contacts.optional(),
  unverifiedAddresses: dossierSchema.shape.addresses.optional(),
  fieldAudit: z.array(z.object({
    field: z.enum(contactFields),
    status: z.enum(["已核实", "来源已披露", "有线索待核实", "已查未找到", "核查未完成"]),
    first: fieldReview.optional(),
    second: fieldReview.optional(),
  })).optional(),
  unverifiedWebsite: z
    .object({ url: text, sourceUrl: text, reason: text })
    .optional(),
  assessmentEvidence: z
    .array(
      z.object({ category: z.enum(categories), sourceUrl: text, quote: text }),
    )
    .optional(),
});
export type Dossier = z.infer<typeof persistedDossierSchema>;
export const researchDossierSchema = dossierSchema.extend({
  disclosures: z.array(disclosure).optional(),
  sourceReads: z.array(sourceReview).optional(),
  websiteReceipts: z.array(websiteEvidence.extend({ url: text })).optional(),
  opportunityBasis,
  people: z.array(personEvidence),
  websiteEvidence,
  assessmentQuotes: z.array(text),
  fieldReviews: fieldReviews.partial().optional(),
});
export type ResearchSubmission = z.infer<typeof researchDossierSchema>;
export const contactFollowupSchema = dossierSchema
  .pick({
    addresses: true,
    contacts: true,
    facts: true,
  })
  .extend({
    disclosures: z.array(disclosure).optional(),
    people: z.array(personEvidence),
    website: text,
    websiteEvidence,
    reviews: z.array(sourceReview),
    fieldReviews: fieldReviews.partial().optional(),
    projectSignals: z.array(projectSignal).optional(),
    reassessment: researchDossierSchema
      .pick({
        procurementRole: true,
        opportunity: true,
        opportunityBasis: true,
        fit: true,
        score: true,
        reasons: true,
        assessmentQuotes: true,
      })
      .extend({ match: z.enum(["matched", "pending"]) })
      .nullable(),
  });
export type ContactFollowup = z.infer<typeof contactFollowupSchema>;
export function prepareDossier(value: unknown) {
  const d = persistedDossierSchema.parse(value);
  for (const category of categories) {
    if (
      !d.facts.some((f) => f.category === category && f.kind === "fact") &&
      !d.gaps.some(
        (g) =>
          g.category === category &&
          (g.status === "未调查" ||
            g.attempts.some((attempt) => attempt.trim())),
      )
    )
      d.gaps.push({
        category,
        status: "未调查",
        detail: "执行结果缺少该类调查记录",
        attempts: [],
      });
  }
  if (d.gaps.some((g) => g.status === "未调查")) d.depth = "incomplete";
  return d;
}
const discoveryLead = z.object({
  kind: z.enum(["open", "investment", "permit"]),
  sourceUrl: text,
  location: text,
  action: text,
  quote: text,
});
const discoveredCompany = z.object({ name: text, website: text, reason: text,
  location: text.optional() });
export const discoverySchema = z.object({
  candidates: z.array(discoveredCompany.extend({ lead: discoveryLead.nullable().optional() })),
  queries: z.array(text),
  coverage: text,
  nextSteps: z.array(text),
});
export const discoveryAgentSchema = discoverySchema.extend({
  candidates: z.array(discoveredCompany.extend({ location: text, lead: discoveryLead.nullable() })),
});
export const inventoryDiscoveryAgentSchema = discoveryAgentSchema.extend({
  candidates: z.array(discoveredCompany.extend({
    location: text, lead: z.null(),
    producerSourceUrl: text, producerEvidence: text,
    sizeStatus: z.enum(["within_scope", "unverified"]),
  })),
  reviewedSubjects: z.array(z.object({
    name: text, aliases: z.array(text), sourceUrl: text, evidence: text,
    finding: z.enum(["clearly_large", "not_producer", "unresolved"]),
  })),
  openedSources: z.array(text),
});
export function validateDossier(value: unknown) {
  const d = persistedDossierSchema.parse(value);
  if (!d.name.trim() || !d.identityEvidence.trim())
    throw Error("企业身份依据缺失");
  for (const f of d.facts) {
    if (f.kind === "fact" && (!f.sourceUrl.trim() || !f.quote.trim()))
      throw Error("事实缺少来源或摘录");
  }
  if (d.depth === "complete" && d.gaps.some((g) => g.status === "未调查"))
    throw Error("未调查的关键字段不能标记深查完成");
  if (d.score !== null && !d.reasons.length) throw Error("评分缺少理由");
  for (const c of d.contacts) if (!c.sourceUrl) throw Error("联系方式缺少出处");
  return d;
}
export function csvCell(value: unknown) {
  let s = String(value ?? "");
  if (/^[\s]*[=+@-]/.test(s)) s = "'" + s;
  return '"' + s.replaceAll('"', '""') + '"';
}
