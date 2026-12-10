import assert from "node:assert/strict";
import { test } from "node:test";
import { codexOutputSchema, discoveryMcpSearch, type agent } from "../src/agent";
import { companyDiscoveryAgentSchema, contactFollowupSchema, discoveryAgentSchema, discoverySchema, inventoryDiscoveryAgentSchema, researchDossierSchema } from "../src/domain";
import { migrate, openDB } from "../src/db";
import { Store } from "../src/store";
import { Worker } from "../src/worker";

function checkStrict(value: unknown, path = "") {
  if (!value || typeof value !== "object") return;
  if ("properties" in value) {
    const { properties, required, additionalProperties } = value as {
      properties: object; required: string[]; additionalProperties: boolean;
    };
    assert.equal(additionalProperties, false, path);
    assert.deepEqual([...required].sort(), Object.keys(properties).sort(), path);
  }
  for (const [key, child] of Object.entries(value)) checkStrict(child, path + "/" + key);
}

test("actual Codex CLI discovery and delegation receipt schemas use required keys at every object", () => {
  const schema = JSON.parse(codexOutputSchema(discoveryAgentSchema));
  checkStrict(schema);
  checkStrict(JSON.parse(codexOutputSchema(companyDiscoveryAgentSchema)));
  checkStrict(JSON.parse(codexOutputSchema(inventoryDiscoveryAgentSchema)));
  assert.ok(schema.properties.candidates.items.required.includes("location"));
  const saved = { candidates: [{ name: "Legacy company", website: "", reason: "" }],
    queries: [], coverage: "", nextSteps: [] };
  assert.deepEqual(discoverySchema.parse(saved), saved);
  assert.equal(discoveryAgentSchema.safeParse({
    ...saved, candidates: [{ ...saved.candidates[0], location: "", lead: null }],
  }).success, true);
  for (const phase of [researchDossierSchema, contactFollowupSchema]) {
    const receipt = JSON.parse(codexOutputSchema(phase, true));
    checkStrict(receipt);
    assert.deepEqual(Object.keys(receipt.properties), ["delegated"]);
  }
});

test("only the precise official public search event is allowed in ordinary discovery", () => {
  const web = { type: "mcp_tool_call", server: "codex_apps", tool: "search_service.web_run",
    status: "completed", result: { isError: false } };
  assert.deepEqual(discoveryMcpSearch(web, false, false, true), { gateway: false, success: true });
  assert.deepEqual(discoveryMcpSearch({ ...web, result: { isError: true } }, false, false, true),
    { gateway: false, success: false });
  assert.deepEqual(discoveryMcpSearch({ ...web, error: "rejected" }, false, false, true),
    { gateway: false, success: false });
  assert.deepEqual(discoveryMcpSearch({ ...web, result: null }, false, false, true), { gateway: false, success: false });
  assert.equal(discoveryMcpSearch(web, true, false, true), undefined);
  assert.equal(discoveryMcpSearch(web, false, true, true), undefined);
  assert.equal(discoveryMcpSearch(web, false, false, false), undefined);
  assert.equal(discoveryMcpSearch({ ...web, tool: "search_service.other" }, false, false, true), undefined);
  assert.equal(discoveryMcpSearch({ ...web, server: "other" }, false, false, true), undefined);
  assert.equal(discoveryMcpSearch({ ...web, type: "command_execution" }, false, false, true), undefined);
  assert.deepEqual(discoveryMcpSearch({ ...web, server: "agico_public", tool: "read_public" }, true, false, true),
    { gateway: true, success: true });
});

test("an explicit isolated continuation reopens the first batch rejected before any search and keeps the old failure", async () => {
  const db = await openDB(":memory:");
  try {
    await migrate(db);
    const store = new Store(db);
    const { id } = await store.create("location-schema-retry", { country: "巴西", product: "水泥厂", target: 1 });
    const seen: string[] = [];
    const receiver: typeof agent = async (prompt) => {
      seen.push(prompt.match(/第 \d+\/\d+ 批/u)?.[0] ?? "no batch");
      if (seen.length === 1) throw Error(`{"error":{"code":"invalid_json_schema","message":"Missing 'location'"},"status":400}`);
      throw Error("isolated stop after proving first-batch dispatch");
    };
    await new Worker(store, null, undefined, undefined, 1, receiver).tick(id);
    const failed = await store.run(id);
    assert.equal(failed.status, "failed");
    assert.equal(failed.checkpoint.discoveryProgress.stopReason, "error");
    await db.query("UPDATE runs SET status='queued', resume_count=resume_count+1 WHERE id=$1", [id]);
    await new Worker(store, null, undefined, undefined, 1, receiver).tick(id);
    const events = await store.events(id);
    assert.ok(events.some(e => e.kind === "discovery_schema_recovery"));
    assert.equal(events.filter(e => e.kind === "discovery_attempt_error").length, 2);
    assert.ok(seen.every(s => s.startsWith("第 1/")));
    assert.equal(seen.length, 2);
    assert.equal((await store.run(id)).checkpoint.locationSchemaRecovered, true);
  } finally { await db.close(); }
});

test("manual recovery of the known search false positive keeps 29 completed companies and starts batch 18 only", async () => {
  const db = await openDB(":memory:");
  try {
    await migrate(db);
    const store = new Store(db);
    const { id } = await store.create("public-web-run-misclassified", { country: "巴西", product: "水泥厂", target: 200 });
    const candidates = Array.from({ length: 29 }, (_, i) => ({ name: "Fábrica " + i, reason: "", website: "" }));
    const done = candidates.map(c => c.name);
    const direction = "另一独立市场";
    await store.checkpoint(id, { done, discovery: { candidates, queries: ["原查询"], coverage: "", nextSteps: [direction] },
      discoveryProgress: { batchesDone: 17, failedBatches: 1, uncoveredBatches: [17], stopReason: "error",
        complete: false, remainingDirections: [direction] } });
    await store.event(id, "codex", "独立方向", { threadId: "01a220c3-078b-7e10-874a-827cd6a49c19" });
    await store.event(id, "codex", "公司并行调查", { company: "Fábrica 1", data: { threadId: "other" } });
    await store.event(id, "discovery_attempt_error", "第17批", { error: "Error: 执行端试图使用未授权工具" });
    await store.finish(id, "partial", "已保留本轮档案");
    await db.query("UPDATE runs SET status='queued', resume_count=resume_count+1 WHERE id=$1", [id]);
    let count = 0;
    const receiver: typeof agent = async (prompt, schema, _signal, _event, options) => {
      count++;
      assert.equal(schema, discoveryAgentSchema);
      assert.ok(!options?.delegateCompany);
      assert.ok(prompt.includes(direction));
      throw Error("isolated stop after proving new direction dispatch");
    };
    await new Worker(store, null, undefined, undefined, 1, receiver).tick(id);
    assert.equal(count, 1);
    const { checkpoint } = await store.run(id);
    assert.deepEqual(checkpoint.done, done);
    assert.deepEqual(checkpoint.discovery.candidates, candidates);
    assert.equal(checkpoint.publicSearchRecovered, true);
    assert.equal(checkpoint.discoveryProgress.batchesDone, 18);
    assert.deepEqual(checkpoint.discoveryProgress.uncoveredBatches, [17,18]);
    assert.ok((await store.events(id)).some(e => e.kind === "discovery_tool_recovery"));
  } finally { await db.close(); }
});

test("manual continuation recognizes legacy receipt failures on arbitrary tasks without redispatching settled work", async () => {
  const db = await openDB(":memory:");
  try {
    await migrate(db);
    const store = new Store(db);
    const { id } = await store.create("resume-receipt-checkpoint", { country: "巴西", product: "水泥厂", target: 50 });
    const done = ["Fábrica já confirmada"];
    const direction = "独立调查新地区";
    const add = { name: done[0], reason: "", website: "" };
    await store.checkpoint(id, { done, discovery: { candidates: [add], queries: ["旧查询"], coverage: "", nextSteps: [direction] },
      discoveryProgress: { batchesDone: 8, failedBatches: 1, uncoveredBatches: [8], stopReason: "error",
        complete: false, remainingDirections: [direction] } });
    await store.event(id, "discovery_attempt_error", "旧回执解析失败", {
      error: "SyntaxError: Expected ',' or '}' after property value in JSON at position 3249",
    });
    await store.finish(id, "partial", "保留历史记录");
    await db.query("UPDATE runs SET status='queued', resume_count=resume_count+1 WHERE id=$1", [id]);
    let calls = 0;
    const receiver: typeof agent = async (prompt, schema, _signal, _event, options) => {
      calls++;
      assert.equal(schema, discoveryAgentSchema);
      assert.ok(!options?.delegateCompany);
      assert.ok(prompt.includes(direction));
      throw Error("isolation stop");
    };
    await new Worker(store, null, undefined, undefined, 1, receiver).tick(id);
    const { checkpoint } = await store.run(id);
    assert.equal(calls, 1);
    assert.equal(checkpoint.discoveryProgress.batchesDone, 9);
    assert.deepEqual(checkpoint.done, done);
    assert.deepEqual(checkpoint.discovery.candidates, [add]);
    assert.equal(checkpoint.resumedDiscoveryGeneration, 1);
    assert.ok((await store.events(id)).some(e => e.kind === "discovery_checkpoint_recovery"));
  } finally { await db.close(); }
});

test("a continuation inherits an old TLS error and advances from batch 9 without repeating settled companies", async () => {
  const db = await openDB(":memory:");
  try {
    await migrate(db);
    const store = new Store(db);
    const input = { country: "巴西", product: "水泥生产线", type: "中小型水泥厂", target: 200,
      notes: "尽可能多的找到目标公司为准,暂不考虑是否有产品采购需求, 尽可能详细的挖出企业背景信息" };
    const parent = await store.create("tls-error-parent", input);
    const candidates = [{ name: "Arquivo confirmado Ltda", website: "", reason: "" }];
    await store.checkpoint(parent.id, { done: [candidates[0].name],
      discovery: { candidates, queries: ["已覆盖的地区"], coverage: "", nextSteps: [] },
      discoveryProgress: { batchesDone: 9, failedBatches: 1, uncoveredBatches: [9], stopReason: "error", complete: false } });
    await store.event(parent.id, "discovery_attempt_error", "历史流中断", {
      error: "Error: Reconnecting... 2/5 (stream disconnected before completion: IO error: peer closed connection without sending TLS close_notify ... unexpected-eof)",
    });
    await store.finish(parent.id, "partial", "历史断点");
    const id = "tls-recovery-child";
    await store.ensureRun(id, parent.input, parent.id);
    const receiver: typeof agent = async (prompt, schema) => {
      assert.equal(schema, discoveryAgentSchema);
      assert.match(prompt, /第 10\//u);
      assert.match(prompt, /"uncoveredBatches":\[9\]/u);
      assert.match(prompt, /按企业与条件的匹配度发现/u);
      assert.doesNotMatch(prompt, /首批先找能反查合同或投资披露的设备选型/u);
      throw Error("isolated proof completed");
    };
    await new Worker(store, null, undefined, undefined, 1, receiver).tick(id);
    const events = await store.events(id);
    assert.deepEqual(events.find(e => e.kind === "discovery_checkpoint_recovery")?.payload,
      { previousBatch: 9, reason: "connection" });
    assert.match(String(events.findLast(e => e.kind === "discovery_attempt_error")?.message ?? ""), /第 10 批/u);
    assert.equal((await store.run(id)).checkpoint.discoveryProgress.batchesDone, 10);
    assert.equal((await store.run(parent.id)).checkpoint.discoveryProgress.batchesDone, 9);
  } finally { await db.close(); }
});
