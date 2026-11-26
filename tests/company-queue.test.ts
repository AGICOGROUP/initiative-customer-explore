import assert from "node:assert/strict";
import { test } from "node:test";
import { companyQueue } from "../src/company-queue";

const leads = (...names: string[]) =>
  names.map((name) => ({ name, website: "", reason: "" }));

test("new batches fill ten company slots and each vacancy admits one company", async () => {
  const companies = [
    "A",
    "B",
    "C",
    "D",
    "E",
    "F",
    "G",
    "H",
    "I",
    "J",
    "K",
    "L",
  ];
  const started: string[] = [];
  const release = new Map<string, () => void>();
  const queue = companyQueue(
    ["previous"],
    async ({ name }) => {
      started.push(name);
      await new Promise<void>((resolve) => release.set(name, resolve));
    },
    new AbortController().signal,
  );
  queue.submit(leads("previous", ...companies.slice(0, 2)));
  assert.deepEqual(started, companies.slice(0, 2));
  queue.submit(leads("previous", ...companies));
  assert.deepEqual(started, companies.slice(0, 10));
  release.get("B")!();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(started, companies.slice(0, 11));
  release.get("K")!();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(started, companies);
  for (const finish of release.values()) finish();
  await queue.drain();
});

test("cancellation leaves queued companies for recovery", async () => {
  const controller = new AbortController();
  const started: string[] = [];
  const queue = companyQueue(
    [],
    async ({ name }) => {
      started.push(name);
      controller.abort();
    },
    controller.signal,
  );
  queue.submit(leads("A", "B"));
  await assert.rejects(queue.drain(), { name: "AbortError" });
  assert.deepEqual(started, ["A"]);
});
