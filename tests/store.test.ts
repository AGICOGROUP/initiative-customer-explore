import { test } from "node:test";
import assert from "node:assert/strict";
import { openDB, migrate } from "../src/db";
import { Store } from "../src/store";
import { csvCell, validateDossier, prepareDossier } from "../src/domain";
import { publicAddress } from "../src/evidence";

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
