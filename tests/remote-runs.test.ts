import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { migrate, openDB } from "../src/db";
import { RemoteRuns } from "../src/remote-runs";
import { Store } from "../src/store";

test("dashboard cursors remain exact, ordered, and scoped to one task", async () => {
  const db = await openDB(":memory:");
  try {
    await migrate(db);
    const store = new Store(db);
    const input = { country: "巴西", product: "搅拌站" };
    const first = await store.create("dashboard-first", input);
    const second = await store.create("dashboard-second", input);
    await db.query("SELECT setval('events_id_seq', 9007199254740991)");
    await store.event(first.id, "stage", "第一条记录");
    await store.event(second.id, "stage", "另一任务");
    await store.event(first.id, "stage", "第二条记录");
    const events = await store.dashboardEvents(first.id);
    assert.deepEqual(events.map(({ id }) => id), ["9007199254740992", "9007199254740994"]);
    assert.equal(await store.hasRunEvent(first.id, "9007199254740993"), false);
    assert.deepEqual(await store.dashboardEvents(first.id, events[0].cursor), [events[1]]);
    assert.deepEqual(await store.dashboardEvents(first.id, events[1].cursor), []);
    await store.finish(first.id, "partial", "交付完成");
    assert.equal((await store.runActivity(first.id)).status, "partial");
    assert.equal((await store.dashboardEvents(first.id, events[1].cursor))[0].kind, "finish");
  } finally {
    await db.close();
  }
});

test("continuing a run reopens the active continuation instead of queuing another", async () => {
  const db = await openDB(":memory:");
  try {
    await migrate(db);
    const store = new Store(db);
    const input = {
      country: "巴西",
      product: "混凝土搅拌站",
      target: 100,
      minutes: 240,
    };
    const original = await store.create("original-run", input);
    await store.finish(original.id, "failed", "启动失败");
    const [first, second] = await Promise.all([
      store.submitRun("continue-first", input, original.id),
      store.submitRun(
        "continue-second",
        { ...input, country: "墨西哥" },
        original.id,
      ),
    ]);
    assert.equal(first.id, second.id);
    await store.stage(first.id, "多方向发现");
    await db.query("UPDATE runs SET status='running' WHERE id=$1", [first.id]);
    const queued = await store.create("legacy-duplicate", input, original.id);
    const resumed = await store.submitRun("continue-third", input, original.id);
    assert.equal(resumed.id, first.id);
    assert.notEqual(resumed.id, queued.id);
    assert.equal((await store.submitRun("browser-retry", input)).id, first.id);
    assert.equal(
      (await store.submitRun("changed-conditions", { ...input, target: 120 }))
        .id,
      first.id,
    );
    assert.equal(
      (await store.submitRun("blank-while-active", {})).id,
      first.id,
    );
    await store.finish(first.id, "failed", "网页暂不可用");
    await store.finish(queued.id, "cancelled", "排队重复");
    await assert.rejects(async () => store.submitRun("blank-while-idle", {}));
    const next = await store.submitRun("continue-new", input, original.id);
    assert.notEqual(next.id, first.id);
    assert.equal(next.status, "queued");
  } finally {
    await db.close();
  }
});

test("remote task claims, events, and result publication are idempotent and fenced", async () => {
  const db = await openDB(":memory:");
  try {
    await migrate(db);
    const store = new Store(db);
    const remote = new RemoteRuns(db);
    await remote.migrate();
    const task = await store.create("test-run-1", {
      country: "印度西部",
      type: "商混",
      product: "搅拌站",
    });
    const [first, second] = await Promise.all([
      remote.claim("one"),
      remote.claim("two"),
    ]);
    const claim = first || second;
    assert.equal(claim.id, task.id);
    assert.equal(Boolean(first) && Boolean(second), false);
    const owner = first ? "one" : "two";
    const repeat = await remote.claim(owner);
    assert.equal(repeat.attempt, claim.attempt);
    assert.equal((await store.run(task.id)).stage, "已领取");
    const event = {
      owner,
      attempt: claim.attempt,
      seq: 1,
      kind: "codex",
      message: "Codex 已启动",
      payload: null,
    };
    assert.equal(await remote.event(task.id, event), true);
    assert.equal(await remote.event(task.id, event), true);
    assert.equal(
      (await store.events(task.id)).filter((e: any) => e.kind === "codex")
        .length,
      1,
    );
    await db.query(
      "UPDATE remote_runs SET lease_until=now()-interval '1 second' WHERE run_id=$1",
      [task.id],
    );
    const takeover = await remote.claim("new");
    assert.equal(takeover.attempt, claim.attempt + 1);
    assert.equal(await remote.event(task.id, { ...event, seq: 2 }), false);
    const bytes = Buffer.from("PK\x03\x04test bytes");
    const result = {
      owner: "new",
      attempt: takeover.attempt,
      status: "completed" as const,
      summary: "实际零结果",
      cards: [],
      excel: bytes.toString("base64"),
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
    assert.equal(await remote.publish(task.id, result), true);
    assert.equal(await remote.publish(task.id, result), true);
    assert.equal(
      await remote.publish(task.id, { ...result, summary: "different" }),
      false,
    );
    assert.equal(
      await remote.publish(task.id, {
        ...result,
        owner,
        attempt: claim.attempt,
      }),
      false,
    );
    assert.equal((await store.run(task.id)).status, "completed");
    assert.equal((await remote.result(task.id))?.excel, result.excel);
    const input = { country: "印度西部", type: "商混", product: "搅拌站" };
    const secondTask = await store.create("test-run-2", input);
    const thirdTask = await store.create("test-run-3", input);
    await db.query(
      "UPDATE runs SET created_at=created_at-interval '1 second' WHERE id=$1",
      [secondTask.id],
    );
    const retries = await Promise.all([
      remote.claim("same"),
      remote.claim("same"),
    ]);
    assert.deepEqual(
      retries.map((item) => item.id),
      [secondTask.id, secondTask.id],
    );
    assert.equal((await store.run(thirdTask.id)).status, "queued");
  } finally {
    await db.close();
  }
});
