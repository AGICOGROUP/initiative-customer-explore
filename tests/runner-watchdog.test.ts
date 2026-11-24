import assert from "node:assert/strict";
import { test } from "node:test";
import { RunnerWatchdog } from "../src/runner-watchdog";

test("starts recovery after ten unchanged minutes and ignores finished or idle tasks", () => {
  const check = new RunnerWatchdog();
  assert.equal(check.stalledTask(600_000), null);

  check.observe({ taskId: "brazil", marker: "52" }, 0);
  check.observe({ taskId: "brazil", marker: "52" }, 590_000);
  assert.equal(check.stalledTask(599_999), null);
  assert.equal(check.stalledTask(600_000), "brazil");

  check.observe({ taskId: "brazil", marker: "53" }, 610_000);
  assert.equal(check.stalledTask(1_209_999), null);
  assert.equal(check.stalledTask(1_210_000), "brazil");

  check.observe(null, 1_210_001);
  assert.equal(check.stalledTask(2_000_000), null);
});

test("a different task with the same log count gets its own window", () => {
  const check = new RunnerWatchdog();
  check.observe({ taskId: "first", marker: "10" }, 0);
  check.observe({ taskId: "second", marker: "10" }, 590_000);
  assert.equal(check.stalledTask(600_000), null);
  assert.equal(check.stalledTask(1_190_000), "second");
});
