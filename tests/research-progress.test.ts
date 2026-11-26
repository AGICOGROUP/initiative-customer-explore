import test from "node:test";
import assert from "node:assert/strict";
import type { Dossier } from "../src/domain";
import { researchProgress } from "../src/research-progress";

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
