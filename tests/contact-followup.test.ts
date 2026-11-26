import assert from "node:assert/strict";
import { test } from "node:test";
import {
  auditContactFields,
  companySources,
  mergeContactFollowup,
  reassessFollowup,
  sourceReviews,
} from "../src/contact-followup";
import {
  contactFields,
  contactFollowupSchema,
  prepareDossier,
  researchDossierSchema,
  type ResearchSubmission,
} from "../src/domain";
import { applyEvidence, parsePublicHtml } from "../src/evidence";
import { dossierPeople } from "../src/dossier-presentation";
import { retainResearchLeads } from "../src/worker";
import { migrate, openDB } from "../src/db";
import { Store } from "../src/store";

test("followup is resumable, preserves first findings and records every source separately", async () => {
  const candidate = {
    name: "Mira Beton",
    website: "https://mira.test",
    reason: "",
  };
  const first = researchDossierSchema.parse({
    name: candidate.name,
    aliases: [],
    country: "土耳其",
    city: "Ankara",
    website: candidate.website,
    identityEvidence: "Mira Beton",
    business: "",
    fit: "",
    match: "matched",
    depth: "incomplete",
    addresses: [],
    contacts: [],
    people: [],
    websiteEvidence: {
      sourceUrl: candidate.website + "/about#team",
      quote: "Mira Beton",
    },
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
    gaps: [],
    facts: [
      {
        category: "联系渠道",
        claim: "来源",
        kind: "fact",
        sourceUrl: "https://mira.test/project.pdf#page=4",
        quote: "Mira Beton",
        eventDate: "",
      },
    ],
    opportunityBasis: null,
    assessmentQuotes: [],
  });
  const db = await openDB(":memory:");
  try {
    await migrate(db);
    const store = new Store(db);
    const run = await store.create("contact-followup-test", {
      country: "土耳其",
      product: "搅拌站",
    });
    await store.archiveSubmission(run.id, candidate.name, first);
    assert.equal(await store.contactFollowup(run.id, candidate.name), null);
    const extra = contactFollowupSchema.parse({
      reassessment: null,
      website: "https://wrong.test",
      websiteEvidence: { sourceUrl: "https://wrong.test", quote: "Mira Beton" },
      people: [],
      addresses: [],
      contacts: [
        {
          kind: "person",
          name: "Lara Yılmaz",
          role: "Satın Alma Müdürü",
          channel: "lara@mira.test",
          status: "工作邮箱",
          sourceUrl: "https://mira.test/team",
        },
      ],
      facts: first.facts,
      reviews: [
        {
          url: "https://mira.test/about",
          outcome: "read",
          detail: "核对了企业名称",
        },
      ],
    });
    await store.archiveContactFollowup(run.id, candidate.name, extra);
    const restored = (await store.contactFollowup(run.id, candidate.name))!;
    const merged = mergeContactFollowup(first, prepareDossier(first), restored);
    assert.equal(merged.name, first.name);
    assert.equal(merged.website, first.website);
    assert.deepEqual(merged.contacts, extra.contacts);
    assert.equal(merged.facts.length, 1);
    assert.deepEqual(
      (await store.submission(run.id, candidate.name))?.contacts,
      [],
    );
    const urls = companySources(first, candidate);
    const projectUrl = "https://mira.test/purchase(1).pdf#page=4";
    assert.deepEqual(
      companySources(
        {
          ...first,
          opportunityBasis: {
            sourceUrl: projectUrl,
            kind: "open_procurement",
            asset: "",
            buyer: "",
            action: "",
            projectQuote: "",
            dateQuote: "",
          },
        },
        {
          ...candidate,
          reason: `[采购](${projectUrl})；合同 https://mira.test/award。`,
        },
      ),
      [...urls, projectUrl, "https://mira.test/award"],
    );

    const commercial = {
      ...first.facts[0],
      category: "项目与采购角色" as const,
      quote: "Mira Beton operates a concrete plant",
      claim: "厂站经营",
    };
    const combined = {
      ...first,
      facts: [
        commercial,
        { ...commercial, category: "主体与地点" as const },
        { ...commercial, category: "业务与设备场景" as const },
      ],
    };
    const pages = new Map([
      [
        commercial.sourceUrl,
        {
          url: commercial.sourceUrl,
          text: commercial.quote,
          links: [],
          title: "",
        },
      ],
    ]);
    const original = prepareDossier(first);
    const verified = prepareDossier(combined);
    const proposal = {
      match: "matched" as const,
      score: 5,
      reasons: ["厂站经营"],
      procurementRole: "运营",
      fit: "厂站",
      opportunity: "采购待核",
      opportunityBasis: null,
      assessmentQuotes: [commercial.quote],
    };
    assert.equal(
      reassessFollowup(original, verified, combined, proposal, pages).score,
      5,
    );
    assert.equal(
      reassessFollowup(
        original,
        verified,
        combined,
        { ...proposal, score: 2 },
        pages,
      ).score,
      2,
    );
    assert.equal(
      reassessFollowup(
        original,
        verified,
        combined,
        { ...proposal, assessmentQuotes: ["未经核实"] },
        pages,
      ),
      verified,
    );
    assert.equal(
      reassessFollowup(original, verified, combined, undefined, pages),
      verified,
    );
    assert.deepEqual(urls, [
      "https://mira.test/about",
      "https://mira.test/",
      "https://mira.test/project.pdf#page=4",
    ]);
    const reviews = sourceReviews(urls, restored.reviews, new Set([urls[2]]));
    assert.deepEqual(
      reviews.map((x) => [x.outcome, x.checkedByExecutor]),
      [
        ["read", false],
        ["unchecked", false],
        ["unchecked", true],
      ],
    );

    const firstPage = "https://mira.test/";
    const teamPage = "https://mira.test/team";
    const blocked = "https://mira.test/unreadable";
    const pending = { ...extra.contacts[0], status: "个人归属待核实" };
    const published = { ...pending, status: "官网原文明确归属，投递有效性未验证" };
    const person = { name: pending.name, role: "", quote: "Lara Yılmaz", sourceUrl: firstPage };
    const current = { ...person, role: pending.role, quote: "Lara Yılmaz – Satın Alma Müdürü", sourceUrl: teamPage };
    const shared = {
      kind: "general" as const, name: "Mira Beton", role: "公司邮箱",
      channel: "info@mira.test", sourceUrl: firstPage, status: "官网公开",
    };
    const initial = {
      ...first, website: firstPage, websiteEvidence: { sourceUrl: firstPage, quote: "© Mira Beton" },
      people: [person], contacts: [pending, shared], facts: [],
    };
    const html = (url: string, body: string) =>
      parsePublicHtml(url, `<title>Mira Beton</title><body>${body}</body>`);
    const sourcePages = new Map([[firstPage, html(firstPage,
      "<p>Lara Yılmaz</p><p>info@mira.test</p><footer>© Mira Beton</footer>")]]);
    const verify = (record: ResearchSubmission) =>
      retainResearchLeads(applyEvidence(prepareDossier(record), sourcePages, []), record, candidate);
    const initialChecked = verify(initial);
    assert.equal(initialChecked.website, firstPage);
    assert.equal(initialChecked.unverifiedContacts?.[0]?.channel, published.channel);
    assert.equal(dossierPeople(initialChecked)[0].role, "");
    const address = { address: "Mira Cad. 17 Ankara", type: "总部", sourceUrl: teamPage };
    const firstReviews = Object.fromEntries(contactFields.map((field) =>
      [field, { outcome: "已查未找到", attempts: [firstPage], detail: "已查企业首页" }])) as NonNullable<typeof first.fieldReviews>;
    const added = mergeContactFollowup(initial, initialChecked, {
      ...extra, addresses: [address], people: [current], facts: [],
      contacts: [
        published,
        { ...shared, ...current, kind: "person" },
        { ...published, sourceUrl: blocked, channel: "unconfirmed@mira.test" },
      ],
    });
    sourcePages.set(teamPage, html(teamPage,
      "<p>Lara Yılmaz – Satın Alma Müdürü</p><p>Lara Yılmaz – lara@mira.test</p><p>Mira Cad. 17 Ankara</p>"));
    const final = verify(added);
    const fieldAudit = auditContactFields(final, firstReviews);
    assert.equal(final.website, firstPage);
    assert.deepEqual(final.addresses, [address]);
    assert.deepEqual(dossierPeople(final).map((p) => [p.role, p.channels.map((c) => c.channel)]),
      [["Satın Alma Müdürü", ["lara@mira.test"]]]);
    assert.deepEqual(final.unverifiedContacts?.map((c) => c.channel), ["info@mira.test", "unconfirmed@mira.test"]);
    assert.equal(fieldAudit.find((item) => item.field === "个人工作邮箱")?.status, "已核实");
    assert.equal(fieldAudit.find((item) => item.field === "个人工作电话")?.status, "已查未找到");
    const incompleteReceipt = contactFollowupSchema.parse({
      ...extra, contacts: [published], fieldReviews: { "官网": firstReviews["官网"] },
    });
    assert.deepEqual(incompleteReceipt.contacts, [published]);
    const auditedWithOmission = auditContactFields(final, firstReviews, incompleteReceipt.fieldReviews);
    assert.equal(auditedWithOmission.find((item) => item.field === "个人工作邮箱")?.status, "已核实");
    assert.equal(auditedWithOmission.find((item) => item.field === "个人工作电话")?.status, "核查未完成");
    const onlyPendingOffice = auditContactFields({
      ...final, contacts: [{ ...shared, kind: "department", status: "当前有效性待核实" }],
    });
    assert.equal(onlyPendingOffice.find((item) => item.field === "企业邮箱")?.status, "有线索待核实");

    const recovered = reassessFollowup(
      initialChecked,
      { ...final, facts: combined.facts },
      { ...added, ...combined, website: "https://wrong.test", websiteEvidence: extra.websiteEvidence },
      proposal,
      new Map([...sourcePages, ...pages]),
    );
    assert.equal(recovered.website, firstPage);
    assert.equal(recovered.websiteEvidence?.sourceUrl, firstPage);
  } finally {
    await db.close();
  }
});
