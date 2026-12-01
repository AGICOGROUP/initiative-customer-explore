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

test("traceable project clues move ahead of operating candidates without replacing active work", async () => {
  const started: string[] = [];
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => { finish = resolve; });
  const queue = companyQueue(["already done"], async (candidate) => {
    started.push(candidate.name);
    if (candidate.name === "running") await pending;
  }, new AbortController().signal, 1);
  const hint = { sourceUrl: "https://filing.gov.tr/permit", location: "Plot 24", action: "New plant", quote: "Plot 24 filing" };
  const initial = leads("running", "old operating candidate", "new project", "still operating");
  queue.submit(initial);
  queue.submit([
    ...initial.slice(0, 2),
    { ...initial[2], lead: { kind: "permit", ...hint } },
    { ...leads("procurement")[0], lead: { kind: "open", ...hint } },
    ...leads("already done"),
  ]);
  assert.deepEqual(started, ["running"]);
  finish();
  await queue.drain();
  assert.deepEqual(started, ["running", "procurement", "new project", "old operating candidate", "still operating"]);
});
