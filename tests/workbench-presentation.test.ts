import assert from "node:assert/strict";
import { test } from "node:test";
import { contactFillStatus, deepResearchMessage, type FollowUpJob } from "../src/customer-deep-presentation";
import { workbenchEvent, workbenchNote, workbenchRunOutcome, workbenchStage } from "../src/workbench-presentation";

const job: FollowUpJob = {
  id: "fixture", status: "failed", rounds: 3, maxRounds: 6, changedFields: [],
  error: "DeepSeek HTTP 502 / ChatGPT GPT-6.1 / Codex workspace routing failed",
};
const contactFill = { eligible: true, missing: ["officeEmail", "keyContact"] as const };
const fill = { ...contactFill, missing: [...contactFill.missing] };

test("historical failures display exactly the same label regardless of rounds, gaps and provider", () => {
  assert.equal(contactFillStatus({ job, contactFill: fill }), "补齐失败");
  assert.equal(deepResearchMessage(job), "补齐失败");
  assert.equal(contactFillStatus({ job, contactFill: { eligible: false, missing: [] } }), "补齐失败");
});

test("incomplete, partial and completed statuses preserve distinctions without raw reasons", () => {
  assert.match(contactFillStatus({ job: {...job, status: "incomplete"}, contactFill: fill }), /^本次未补齐 · 已查 3\/6 轮 · 还缺：/);
  assert.match(contactFillStatus({ job: {...job, status: "incomplete", changedFields: ["官网"],
    error: "本次作业累计执行预算已用完；GPT-6.1"}, contactFill: fill }), /^已部分补齐：官网 · 执行时间已用完，仍有方向待查/);
  assert.equal(contactFillStatus({ job: {...job, status: "completed", rounds: undefined} }), "本次未新增已核实资料");
});

test("historical worker data does not render raw event names, summaries or diagnostic notes", () => {
  assert.equal(workbenchEvent("CoDeX-GPT-provider"), "执行进度已记录");
  assert.equal(workbenchEvent("source_error"), "暂未取得来源正文");
  assert.equal(workbenchStage("Codex HTTP 401，第 8 批"), "调查进行中 · 第 8 批");
  assert.equal(workbenchNote("dEeP-sEeK HTTP 401 / CHATGPT"), "技术详情已留存");
  for (const reason of ["模型没有返回合法 JSON", "JSON 解析错误", "invalid JSON", "无法解析的 JSON"])
    assert.equal(workbenchNote(reason), "技术详情已留存");
  assert.equal(workbenchRunOutcome("partial", "原文；DeepSeek HTTP 401"), "本次调查部分完成，已保存的结果可在客户卡片中查看。");
  assert.equal(workbenchNote("企业公开登记地址为工业区"), "企业公开登记地址为工业区");
});
