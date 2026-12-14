import assert from "node:assert/strict"
import test from "node:test"
import { clampRunLimit, MAX_RUN_LIMIT, MIN_RUN_LIMIT } from "./limits"

test("keeps a typed run size inside 1 to 1000", () => {
  assert.equal(clampRunLimit(80), 80)
  assert.equal(clampRunLimit("250"), 250)
  assert.equal(clampRunLimit(0), MIN_RUN_LIMIT)
  assert.equal(clampRunLimit(5000), MAX_RUN_LIMIT)
  assert.equal(clampRunLimit("  "), 50)
  assert.equal(clampRunLimit("12.6"), 13)
})
