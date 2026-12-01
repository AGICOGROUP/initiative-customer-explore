import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { migrate, openDB } from "../src/db";
import { RemoteRuns } from "../src/remote-runs";
import { Store } from "../src/store";
import { inputSchema, prepareDossier } from "../src/domain";

test("new and continued tasks preserve site deliveries, core archives and prior exports", async () => {
  const db = await openDB(":memory:");
  const core = await openDB(":memory:");
  try {
    await Promise.all([migrate(db), migrate(core)]);
    const remote = new RemoteRuns(db), site = new Store(db), store = new Store(core);
    await remote.migrate();
    const input = inputSchema.parse({country:"巴西", product:"水泥厂"});
    const first = await site.submitRun("history-first", input);
    const claim = await remote.claim("isolated-runner");
    await store.ensureRun(first.id, input);
    await store.save(first.id, prepareDossier({
      name: "验证公司", aliases: [], country: "巴西", city: "", website: "", identityEvidence: "测试",
      business: "", fit: "", match: "pending", depth: "incomplete", addresses: [], contacts: [],
      size: "", activity: "", lastActivityDate: "", procurementRole: "", opportunity: "", score: null,
      grade: "待评估", reasons: [], tags: [], suggestion: "", facts: [], gaps: [],
    }));
    const delivered = Buffer.from("504b0304", "hex");
    const result = {
      owner: "isolated-runner", attempt: claim.attempt, status: "partial" as const,
      summary: "隔离交付", cards: JSON.parse(JSON.stringify(await store.cards(first.id))),
      excel: delivered.toString("base64"), sha256: createHash("sha256").update(delivered).digest("hex"),
    };
    assert.ok(await remote.publish(first.id, result));
    await store.finish(first.id, "partial", result.summary);
    const snapshot = await site.run(first.id);
    const coreCards = await store.cards(first.id);
    const published = await remote.result(first.id);
    const events = await site.events(first.id);
    await assert.rejects(site.submitRun("invalid-new-input", {country:""}));

    const next = await site.submitRun("history-new", {...input, country:"土耳其"});
    const replay = await site.submitRun("history-new", {...input, country:"土耳其"});
    assert.equal(replay.id, next.id);
    assert.equal((await remote.claim("isolated-runner")).id,next.id);
    await store.ensureRun(next.id, next.input);
    await store.ensureRun(next.id, next.input);
    await store.finish(next.id,"cancelled","隔离取消");
    await site.finish(next.id,"cancelled","隔离取消");
    const continuation = await site.submitRun("history-continuation", input, first.id);
    assert.equal(continuation.parent_id,first.id);
    assert.equal((await remote.claim("isolated-runner")).parent_id,first.id);
    await store.checkpoint(first.id, {done:["验证公司"]});
    await store.ensureRun(continuation.id,continuation.input,continuation.parent_id);
    await store.ensureRun(continuation.id,continuation.input,continuation.parent_id);
    assert.equal((await store.run(continuation.id)).resume_count,1);
    assert.deepEqual((await store.run(continuation.id)).checkpoint.done,["验证公司"]);
    const inherited = await store.cards(continuation.id);
    assert.equal(inherited.length,1);
    assert.equal(inherited[0].id,coreCards[0].id);
    assert.equal(inherited[0].run_id,continuation.id);

    assert.equal((await site.listRuns()).length,3);
    assert.equal((await store.listRuns()).length,3);
    assert.deepEqual(await site.run(first.id),snapshot);
    assert.deepEqual(await site.events(first.id),events);
    assert.deepEqual(await store.cards(first.id),coreCards);
    assert.deepEqual(await remote.cards(first.id),result.cards);
    assert.deepEqual(await remote.result(first.id),published);
  } finally {
    await Promise.all([db.close(), core.close()]);
  }
});
