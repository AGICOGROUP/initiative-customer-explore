import assert from "node:assert/strict";
import test from "node:test";
import { estimateRemaining } from "./progress";

test("ETA uses recent wall-clock throughput across workers",()=>{
  assert.equal(estimateRemaining([1000,1001], 500, 11, 20_500),null);
  assert.equal(estimateRemaining([40_001,40_002,40_003,40_004],40_000,12,60_000),1);
  assert.equal(estimateRemaining([9,10,11],1,12,400_000),null);
  assert.equal(estimateRemaining([100,200,300],40_000,12,60_000),null);
  assert.equal(estimateRemaining([45_000,46_000,47_000],40_000,0,60_000),null);
});
