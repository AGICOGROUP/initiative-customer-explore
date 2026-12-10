import test from "node:test";
import assert from "node:assert/strict";
import type { Dossier } from "../src/domain";
import { researchProgress } from "../src/research-progress";

test("线上增量和最终快照区分交卷、完成、匹配与去重达标", () => {
  const stages = [
    { kind: "discovery", payload: { count: 4 } },
    { kind: "source_review", payload: { candidateKey: "完成企业" } },
    { kind: "source_review", payload: { candidateKey: "已查待核" } },
    { kind: "source_review_error", payload: { candidateKey: "中断" } },
  ];
  const target = { kind: "target_progress", payload: { requireTwoRounds: true, confirmed: 1 } };
  const row = (name: string, match: string, researchStatus: string) => ({
    dossier: { name, country: "指定地区", city: "某市", match, researchStatus,
      website: "", addresses: [], contacts: [], facts: [], gaps: [], aliases: [] } as unknown as Dossier,
  });
  const rows = [
    row("完成企业", "matched", "两轮完成"),
    row("完成企业", "matched", "两轮完成"),
    row("中断企业", "matched", "二轮未完成"),
    row("已查待核", "pending", "主体归属待核"),
  ];
  assert.equal(researchProgress([...stages, target], []).eligible, 1);
  const result = researchProgress([...stages, target], rows);
  assert.equal(result.eligible, 1);
  assert.equal(result.matched, 3);
  assert.equal(result.saved, 4);
  assert.equal(result.firstSubmitted, 3);
  assert.equal(result.secondCompleted, 2);
  assert.equal(result.secondInterrupted.length, 1);
  assert.equal(researchProgress(stages, rows).eligible, 3);
  assert.equal(researchProgress([...stages, { ...target, payload: { ...target.payload, requireTwoRounds: false } }], rows).eligible, 2);
});

test("旧任务与新任务都按交卷事件计数，来源失败不等于第二轮未完成", () => {
  const cards = [
    {
      dossier: {
        depth: "incomplete",
        match: "pending",
        website: "",
        contacts: [],
        facts: [],
        gaps: [],
      } as unknown as Dossier,
    },
  ];
  const events = [
    { kind: "source_error", message: "旧证据读不到" },
    { kind: "source_review", payload: { company: "旧任务企业" } },
    { kind: "first_round_submitted", payload: { company: "中断企业" } },
    {
      kind: "source_review_error",
      payload: { company: "中断企业", data: { error: "达到 40 次调用上限" } },
    },
    { kind: "first_round_submitted", payload: { company: "正在核查企业" } },
  ];
  const partial = researchProgress(events, cards);
  assert.equal(partial.firstSubmitted, 3);
  assert.equal(partial.secondCompleted, 1);
  assert.equal(partial.evidence.dossiersWithGaps, 1);
  assert.deepEqual(partial.secondInterrupted, [
    { company: "中断企业", reason: "达到 40 次调用上限" },
  ]);
  const completed = researchProgress(
    [
      ...events,
      { kind: "source_review", payload: { company: "中断企业" } },
      { kind: "source_review", payload: { company: "正在核查企业" } },
    ],
    cards,
  );
  assert.equal(completed.secondCompleted, 3);
  assert.deepEqual(completed.secondInterrupted, []);
  assert.equal(completed.evidence.dossiersWithGaps, 1);
});
