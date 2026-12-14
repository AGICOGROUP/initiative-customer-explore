import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { companyCheckpointPrefix, parseSubagentResult, trackSubagent } from "../src/subagent-run";

test("child JSON accepts trailing commas without changing quoted evidence", () => {
  assert.deepEqual(parseSubagentResult('{"quote":"Source, }","x":[1,],}'), {
    quote: "Source, }",
    x: [1],
  });
  assert.throws(() => parseSubagentResult('{"quote": undefined}'), SyntaxError);
  assert.deepEqual(parseSubagentResult('{"quote":"Line one\nLine two\tcell"}'), { quote: "Line one\nLine two\tcell" });
});

test("company output is accepted only from its native child after a recorded search", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "agico-delegation-"));
  const start = new Date();
  const date = [
    String(start.getFullYear()),
    String(start.getMonth() + 1).padStart(2, "0"),
    String(start.getDate()).padStart(2, "0"),
  ];
  const clock = [start.getHours(), start.getMinutes(), start.getSeconds()]
    .map((number) => String(number).padStart(2, "0"))
    .join("-");
  const folder = path.join(root, ...date);
  const events: string[] = [];
  const tracker = trackSubagent(start, (kind) => events.push(kind), root, {
    model: "gpt-6.1-terra",
    effort: "high",
  });
  tracker.setParent("our-parent");
  const childLog = async (id: string, parent: string, native = false) => {
    const lines = [
      {
        type: "session_meta",
        payload: {
          id,
          source: {
            subagent: {
              thread_spawn: {
                parent_thread_id: parent,
                agent_path: "/root/company_research",
              },
            },
          },
        },
      },
      { type: "turn_context", payload: { model: "gpt-6.1-terra", effort: "high" } },
      {
        type: "event_msg",
        payload: {
          type: "item_completed",
          thread_id: id,
          item: native ? {
            type: "WebSearch",
            results: [{ url: `https://example.test/${id}`, title: id, snippet: id }],
          } : {
            type: "McpToolCall",
            server: "codex_apps",
            tool: "search_service.web_run",
            arguments: { open: [{ref_id: "https://example.test/company"}] },
          },
        },
      },
      { type: "event_msg", payload: { type: "item_completed", item: { type: "AgentMessage",
        phase: "commentary", content: [{ type: "text", text: companyCheckpointPrefix + JSON.stringify({ partial: id }) }] } } },
      {
        type: "event_msg",
        payload: {
          type: "task_complete",
          last_agent_message: JSON.stringify({ company: id }),
        },
      },
    ];
    await writeFile(
      path.join(folder, `rollout-${date.join("-")}T${clock}-${id}.jsonl`),
      lines.map((line) => JSON.stringify(line)).join("\n") + "\n",
    );
  };
  try {
    await mkdir(folder, { recursive: true });
    await childLog("other-company", "another-parent");
    await tracker.poll();
    assert.throws(() => tracker.result(true), /原生背调子代理回执/);
    await childLog("assigned-company", "our-parent");
    await tracker.poll();
    await tracker.poll();
    assert.deepEqual(events, ["subagent", "subagent_config", "search"]);
    assert.deepEqual(tracker.result(true), { company: "assigned-company" });
    assert.deepEqual(tracker.checkpoint(), { partial: "assigned-company" });
    await childLog("extra-company", "our-parent");
    await assert.rejects(tracker.poll(), /多个子代理/);
    const batch = trackSubagent(start, () => {}, root, { model: "gpt-6.1-terra", effort: "high" }, false, 5);
    batch.setParent("batch-parent");
    const companies = Array.from({ length: 5 }, (_, index) => `company-${index}`);
    await Promise.all(companies.map(id => childLog(id, "batch-parent", true)));
    await batch.poll();
    assert.deepEqual(batch.completed().map(child => ({
      id: child.agentId,
      receipt: child.result,
      evidence: child.evidence,
    })).sort((a, b) => a.id.localeCompare(b.id)), companies.map(id => ({
      id, receipt: { company: id }, evidence: [{ url: `https://example.test/${id}`, title: id, snippet: id }],
    })));
  } finally {
    const resolved = path.resolve(root);
    assert.equal(path.dirname(resolved), path.resolve(tmpdir()));
    assert.match(path.basename(resolved), /^agico-delegation-/);
    await rm(resolved, { recursive: true, force: true });
  }
});
