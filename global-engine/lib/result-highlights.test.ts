import assert from "node:assert/strict";
import test from "node:test";
import { foldResultText, matchRanges } from "./result-highlights";

test("命中范围保留原文的大小写、重音、组合字符和字面标点", () => {
  for (const [original, query, expected] of [
    ["Cimento Elo", "ELO", "Elo"], ["São Miguel", "sao", "São"],
    ["Sa\u0303o Miguel", "sao", "Sa\u0303o"], ["A+B", "+", "+"], ["ﬂower", "fl", "ﬂ"],
  ]) {
    const hits = matchRanges(original, [foldResultText(query)]);
    assert.deepEqual(hits.map(([a,b]) => original.slice(a,b)), [expected]);
  }
  assert.deepEqual(matchRanges("banana", ["ana"]), [[1,6]]);
  assert.deepEqual(matchRanges("Elo", []), []);
});
