import { test } from "node:test";
import assert from "node:assert/strict";
import { openDB, migrate } from "../src/db";
import { Store } from "../src/store";
import {
  csvCell,
  validateDossier,
  prepareDossier,
  type Dossier,
} from "../src/domain";
import { applyEvidence, publicAddress } from "../src/evidence";

test("候选公司缺少官网和联系方式也会独立入库，旧检查点可以补录", async () => {
  const db = await openDB(":memory:");
  try {
    await migrate(db);
    const store = new Store(db);
    const input = { country: "巴西", product: "搅拌站" };
    const current = await store.create("current-leads", input);
    const legacy = await store.create("legacy-leads", input);
    const checkpoint = {
      discovery: {
        candidates: [{ name: "候选企业", website: "", reason: "当地项目线索" }],
      },
    };
    await store.checkpoint(current.id, checkpoint);
    await store.checkpoint(current.id, checkpoint);
    assert.equal(
      (await db.query("SELECT * FROM research_candidates")).rows.length,
      1,
    );
    await db.query("UPDATE runs SET checkpoint=$2 WHERE id=$1", [
      legacy.id,
      JSON.stringify(checkpoint),
    ]);
    await migrate(db);
    const candidates = (
      await db.query("SELECT name,website,reason FROM research_candidates")
    ).rows;
    assert.deepEqual(
      candidates,
      Array(2).fill({ name: "候选企业", website: "", reason: "当地项目线索" }),
    );
    assert.equal((await store.cards(current.id)).length, 0);
  } finally {
    await db.close();
  }
});

test("外部网页摘要含 NUL 或无效 Unicode 时仍可记录进度", async () => {
  const db = await openDB(":memory:");
  try {
    await migrate(db);
    const store = new Store(db);
    const run = await store.create("web-log-test", {
      country: "巴西",
      product: "搅拌站",
    });
    await store.event(run.id, "search", "工厂\0查询", {
      results: [{ snippet: "混\0凝土\ud800", title: "厂站 📍" }],
    });
    const [saved] = await store.events(run.id);
    assert.equal(saved.message, "工厂查询");
    assert.deepEqual(saved.payload, {
      results: [{ snippet: "混凝土�", title: "厂站 📍" }],
    });
  } finally {
    await db.close();
  }
});

test("重复网页提交只创建一个任务，档案重复保存不新增公司，旧任务结果保持原版本", async () => {
  const db = await openDB(":memory:");
  await migrate(db);
  const store = new Store(db);
  try {
    const input = {
      country: "测试市场",
      type: "商混企业",
      product: "混凝土搅拌站",
      target: 1,
      minutes: 2,
    };
    const r = await store.create("same-request-key", input),
      same = await store.create("same-request-key", input);
    assert.equal(r.id, same.id);
    const dossier = {
      name: "Test Concrete",
      aliases: [],
      country: "测试市场",
      city: "",
      website: "",
      identityEvidence: "隔离测试中的企业身份",
      business: "商混生产",
      fit: "混凝土生产",
      match: "matched",
      depth: "incomplete",
      addresses: [],
      contacts: [],
      size: "未知",
      activity: "未知",
      lastActivityDate: "",
      procurementRole: "未知",
      opportunity: "未知",
      score: 5,
      grade: "常规开发",
      reasons: ["业务匹配"],
      tags: [],
      suggestion: "先核实设备采购角色",
      facts: [],
      gaps: [
        {
          category: "联系渠道",
          status: "未调查",
          detail: "测试",
          attempts: [],
        },
      ],
    };
    await store.save(r.id, dossier);
    await store.save(r.id, dossier);
    assert.equal((await store.cards()).length, 1);
    assert.equal((await store.cards(r.id)).length, 1);
    const r2 = await store.create("second-request-key", input);
    await store.save(r2.id, { ...dossier, score: 7 });
    const before: any[] = await store.cards(r.id),
      after: any[] = await store.cards(r2.id);
    assert.equal(before[0].dossier.score, 5);
    assert.equal(after[0].dossier.score, 7);
    assert.equal(after[0].relation, "更新");
    assert.deepEqual(await store.cards(r.id, [after[0].id]), before);
    assert.deepEqual(await store.cards(r2.id, [before[0].id]), after);
    assert.deepEqual(await store.cards(r.id, ["other-company"]), []);
    assert.throws(
      () => validateDossier({ ...dossier, depth: "complete" }),
      /未调查/,
    );
    assert.throws(() => validateDossier({ ...dossier, score: 10 }));
    const unfinished = prepareDossier({
      ...dossier,
      depth: "complete",
      gaps: [],
    });
    assert.equal(unfinished.depth, "incomplete");
    assert.equal(unfinished.gaps.length, 6);
    await assert.rejects(
      store.create("same-request-key", { ...input, country: "其他市场" }),
      /不同条件/,
    );
  } finally {
    await db.close();
  }
});

test("非评分来源缺失时保留有证据的评分，同时移除未经核实的事实、地址和空渠道", () => {
  const url = "https://example.com/contact";
  const unavailable = "https://example.com/project";
  const place = "20 Market Road, Sample City";
  const production = "We operate three ready-mix concrete plants";
  const dossier: Dossier = validateDossier({
    name: "Sample Concrete",
    aliases: [],
    country: "Sample",
    city: "Sample City",
    website: url,
    identityEvidence: place,
    business: production,
    fit: "RMC",
    match: "matched",
    depth: "complete",
    addresses: [
      { type: "厂站", address: place, sourceUrl: url },
      { type: "办公室", address: "另一个未出现在正文的地址", sourceUrl: url },
    ],
    contacts: [
      {
        name: "",
        role: "业务",
        channel: "info@example.com",
        kind: "general",
        sourceUrl: url,
        status: "公开",
      },
      {
        name: "",
        role: "未知",
        channel: " ",
        kind: "general",
        sourceUrl: url,
        status: "公开",
      },
    ],
    size: "三座厂站，计划新建十座",
    activity: "待核实",
    lastActivityDate: "",
    procurementRole: "",
    opportunity: "待查项目",
    score: 5,
    grade: "常规开发",
    reasons: ["具备相关生产规模"],
    tags: [],
    suggestion: "联系官方业务渠道",
    facts: [
      {
        category: "主体与地点",
        claim: "厂站地址",
        kind: "fact",
        sourceUrl: url,
        quote: place,
        eventDate: "",
      },
      {
        category: "业务与设备场景",
        claim: "商混厂站",
        kind: "fact",
        sourceUrl: url,
        quote: production,
        eventDate: "",
      },
      {
        category: "体量与设施",
        claim: "有三座厂站",
        kind: "fact",
        sourceUrl: url,
        quote: production,
        eventDate: "",
      },
      {
        category: "项目与采购角色",
        claim: "有项目",
        kind: "fact",
        sourceUrl: unavailable,
        quote: "New project",
        eventDate: "",
      },
      {
        category: "体量与设施",
        claim: "计划新建十座",
        kind: "fact",
        sourceUrl: unavailable,
        quote: "Ten plants in the pipeline",
        eventDate: "",
      },
    ],
    gaps: [],
  });
  const pages = new Map([
    [
      url,
      {
        url,
        title: "Contact",
        text: `${place}\n${production}`,
        links: ["mailto:info@example.com"],
      },
    ],
  ]);
  const kept = applyEvidence(structuredClone(dossier), pages, [production]);
  assert.equal(kept.score, 5);
  assert.equal(kept.assessmentEvidence?.[0].sourceUrl, url);
  assert.equal(kept.depth, "incomplete");
  assert.equal(kept.addresses.length, 1);
  assert.equal(kept.contacts.length, 1);
  assert.equal(kept.size, "有三座厂站");
  assert.equal(
    kept.facts.some((fact) => fact.sourceUrl === unavailable),
    false,
  );
  assert.ok(kept.gaps.some((gap) => gap.attempts.includes(unavailable)));

  const unsupported = applyEvidence(structuredClone(dossier), pages, [
    "New project",
  ]);
  assert.equal(unsupported.match, "matched");
  assert.equal(unsupported.score, null);
  assert.equal(unsupported.grade, "待评估");
  assert.deepEqual(unsupported.assessmentEvidence, []);

  const conflicting = structuredClone(dossier);
  conflicting.gaps.push({
    category: "主体与地点",
    status: "待更新",
    detail: "厂站的运营法人需重新确认",
    attempts: [url],
  });
  const pending = applyEvidence(conflicting, pages, [production]);
  assert.equal(pending.match, "pending");
  assert.equal(pending.score, null);
});
test("禁止私网来源及 CSV 公式执行", () => {
  for (const ip of [
    "127.0.0.1",
    "10.0.0.1",
    "172.16.0.1",
    "169.254.169.254",
    "::1",
    "::ffff:127.0.0.1",
  ])
    assert.equal(publicAddress(ip), false, ip);
  assert.equal(publicAddress("8.8.8.8"), true);
  assert.equal(csvCell("=SUM(1,2)"), `"'=SUM(1,2)"`);
});
