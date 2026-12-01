import assert from "node:assert/strict";
import { test } from "node:test";
import { parseResearchResult } from "../src/agent";
import { customerGrade } from "../src/customer-grade";
import { contactFollowupSchema, prepareDossier } from "../src/domain";
import { projectRating } from "../src/project-rating";
import { verifyProjectSignals } from "../src/procurement";

test("new project grade uses persisted evidence, while observations and legacy grades remain distinct", () => {
  const today = new Date("2026-11-28T10:00:00Z");
  const sourceUrl = "https://operator.example/investment";
  const quote = "Operadora Azul aprovou a aquisição da central dosadora para o Lote Norte em 6/10/2026.";
  const d = prepareDossier({
    name: "Operadora Azul", aliases: [], country: "巴西", city: "", website: "https://operator.example/",
    identityEvidence: "原文", business: "", fit: "", match: "matched", depth: "incomplete", addresses: [], contacts: [],
    size: "", activity: "", lastActivityDate: "", procurementRole: "", opportunity: "", score: 5, grade: "常规开发",
    reasons: ["旧评"], tags: [], suggestion: "", facts: [], gaps: [],
    projectSignals: [{ sourceUrl, quote, project: "", buyer: "Operadora Azul", stage: "investment",
      scope: "whole_plant", location: "Lote Norte", equipment: "central dosadora", eventDate: "2026-10-06",
      deadline: "", nextQuestion: "" }],
  });
  assert.equal(customerGrade(d), "B");
  verifyProjectSignals(d, new Map([[sourceUrl, { text: quote }]]), "2026-11-28");
  d.projectRating = projectRating(d, today);
  assert.equal(d.purchaseAssessment?.category, "project");
  assert.equal(customerGrade(d), "A");
  assert.deepEqual([d.projectRating.value, d.projectRating.confidence], [83, 68]);
  d.purchaseAssessment!.category = "observation";
  d.projectRating = projectRating(d, today);
  assert.equal(customerGrade(d), "未评级");
});

test("an unknown fact category does not discard independent result fields", () => {
  const payload = { addresses: [], contacts: [], people: [], website: "", websiteEvidence: {sourceUrl: "", quote: ""},
    reviews: [], reassessment: null, facts: [{ category: "规模信息" },
      { category: "主体与地点", kind: "fact", claim: "right", sourceUrl: "https://example.test", quote: "right", eventDate: "" }] };
  const notices: number[][] = [];
  const result = parseResearchResult(contactFollowupSchema, payload, indices => notices.push(indices));
  assert.deepEqual(notices, [[0]]);
  assert.equal(result.facts.length, 1);
  assert.throws(() => parseResearchResult(contactFollowupSchema, { ...payload, website: 123 }, () => {}));
});
