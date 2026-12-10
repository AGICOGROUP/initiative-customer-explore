import assert from "node:assert/strict";
import { test } from "node:test";
import type { agent } from "../src/agent";
import { AgentPolicyError, policyRejection } from "../src/agent-policy";
import { addDirectorySources, directoryCoverage, prepareDirectory, type DirectoryReader } from "../src/directory-discovery";
import { openDB, migrate } from "../src/db";
import { companyDiscoveryAgentSchema, contactFollowupSchema, researchDossierSchema, type Dossier } from "../src/domain";
import type { DiscoveryState } from "../src/discovery";
import { Store } from "../src/store";
import { Worker } from "../src/worker";
import { discoverHistoricalBatches } from "../src/historical-research/discovery";

const roster = "https://directory.example/public";
const page2 = roster + "?page=2";
const register = "https://registry.example/public";
const blocked = "https://permits.example/listing";
const report = (sourceUrl: string, outcome: "read" | "restricted" = "read") => ({
  sourceUrl, outcome, region: "North", activity: "cold storage", language: "en", sourceType: "public directory",
});
const alpine = ["Alpine Cold Ltd", "BR-10001", "Frostmark", "Polar Group", "North Depot", "cold storage"];
const borough = ["Borough Cold Ltd", "BR-10002", "Frostmark", "Polar Group", "South Depot", "cold storage"];
const third = ["Harbor Cold Ltd", "BR-10003", "", "", "Harbor Depot", "cold storage"];
const south = ["Alpine Cold Ltd", "BR-10001", "Frostmark", "Polar Group", "West Depot", "cold storage"];
const html = (rows: string[][], next = "") =>
  "<table><tr><th>Company Name</th><th>Registration No.</th><th>Brand</th><th>Parent Group</th><th>Site Name</th><th>Activity</th></tr>" +
  rows.map(row => "<tr>" + row.map(cell => "<td>" + cell + "</td>").join("") + "</tr>").join("") +
  "</table>" + (next && '<a rel="next" href="' + next + '">Next</a>');
const candidate = (sourceUrl: string, row: string[], name = row[0]) => ({
  name, website: "", reason: "cold storage", location: row[4], lead: null,
  discoveryRecord: { legalName: name, registrationId: row[1], registry: "Fixture Registry",
    evidence: [{ sourceUrl, quote: row.filter(Boolean).join(" | "), basis: "original" as const, supports: "both" as const }] },
});

test("public-directory rows traverse the real Worker and database across sources and pages", async () => {
  const db = await openDB(":memory:");
  try {
    await migrate(db);
    const store = new Store(db);
    const { id } = await store.create("directory-coverage", {
      country: "指定公开市场", product: "工业冷藏控制器", type: "冷库运营商",
      notes: "只做盘点，无需采购和逐家深挖", target: 3,
    });
    const requests: string[] = [];
    let active = 0;
    let maxActive = 0;
    const read: DirectoryReader = async url => {
      requests.push(url);
      maxActive = Math.max(maxActive, ++active);
      await Promise.resolve();
      active--;
      if (url === blocked) throw Error("HTTP 403");
      assert.ok([roster, page2, register].includes(url));
      return { kind: "html", url, html: url === roster ? html([alpine], "?page=2")
        : url === page2 ? html([alpine, south, third]) : html([borough]) };
    };
    let attempts = 0;
    const runAgent: typeof agent = async (prompt, schema, _signal, _event, options) => {
      assert.equal(schema, companyDiscoveryAgentSchema);
      const pass = ++attempts;
      assert.equal(options?.requireSearch, pass === 1);
      assert.equal(Boolean(options?.directoryOnly), pass > 1);
      if (pass === 2) assert.doesNotMatch(prompt, /Borough Cold Ltd/u);
      if (pass === 3) assert.match(prompt, /Borough Cold Ltd/u);
      if (pass === 4) {
        assert.match(prompt.slice(-850), /West Depot/u, JSON.stringify(requests) + " " + prompt.slice(-850));
        assert.doesNotMatch(prompt.slice(-850), /North Depot/u);
      }
      return schema.parse({ candidates: pass === 1 ? []
        : pass === 2 ? [candidate(roster, alpine), candidate(register, borough), candidate(roster, alpine, "Polar Group")]
          : pass === 3 ? [candidate(register, borough)] : [candidate(page2, south), candidate(page2, third)],
      queries: pass === 1 ? ["public cold storage directory", "public operating register"] : [],
      nextSteps: [], coverage: "fixture",
      sourceReports: pass === 1 ? [report(roster), report(register), report(blocked)] : [report(blocked)],
    });
    };
    await new Worker(store, null, undefined, undefined, 2, runAgent, read).tick(id);
    const run = await store.run(id);
    assert.equal(run.status, "completed", run.summary + " " + JSON.stringify((await store.events(id))
      .filter(event => event.kind === "discovery_attempt_error")).slice(0, 4000));
    assert.equal(attempts, 4);
    assert.equal(maxActive, 3);
    assert.deepEqual(requests, [roster, register, blocked, page2]);
    const cards = await store.cards(id) as { dossier: Dossier }[];
    assert.deepEqual(cards.map(card => card.dossier.name).sort(), [alpine[0], borough[0], third[0]].sort());
    const dossier = cards.find(card => card.dossier.name === alpine[0])!.dossier;
    assert.match(dossier.business, /North Depot/u);
    assert.match(dossier.business, /West Depot/u);
    assert.equal(dossier.discoveryResult?.evidence.length, 2);
    const state = run.checkpoint.discoveryProgress.directory;
    assert.deepEqual(directoryCoverage(state), { readPages: 3, unsupportedPages: 0, unavailablePages: 1,
      pendingPages: 0, extractedRows: 5, reviewedRows: 4, pendingRows: 0, duplicateRows: 1,
      newCompanies: 3, sourcesWithDeclaredPages: [] });
    assert.equal(state.pages["permits.example/listing"].reason, "HTTP 403");
  } finally { await db.close(); }
});

test("PDF page counts and known restrictions remain distinct from reviewed directory records", async () => {
  const signal = new AbortController().signal;
  const manual = "https://certification.example/list.pdf";
  const initial = addDirectorySources(undefined, [report(manual), report(blocked, "restricted")]);
  const state = await prepareDirectory(initial, async url => {
    assert.equal(url, manual);
    return { kind: "table", url: manual + "#page=1", rows: [["Legal name", "Facility Name"], ["Ocean Works", "Quay"]],
      next: [manual + "#page=2"], totalPages: 7 };
  }, signal);
  assert.deepEqual(directoryCoverage(state), { readPages: 1, unsupportedPages: 0, unavailablePages: 1,
    pendingPages: 1, extractedRows: 1, reviewedRows: 0, pendingRows: 1, duplicateRows: 0,
    newCompanies: 0, sourcesWithDeclaredPages: [{ url: manual + "#page=1", pages: 7 }] });
  assert.equal(state.rows[0].roles?.site, "Quay");
});

test("a single-company permit remains a source and does not queue as a market directory", () => {
  const permit = { ...report(blocked), sourceType: "州环境主管部门安装许可证原件第 1 页" };
  const registry = { ...report(register), sourceType: "全州运营许可清册" };
  assert.deepEqual(addDirectorySources(undefined, [permit, registry]).pending.map(page => page.sourceUrl), [register]);
});

test("a policy rejection on a local-row batch stops without replay or recording rows as reviewed", async () => {
  const signal = new AbortController().signal;
  let calls = 0;
  const result = await discoverHistoricalBatches({
    limit: 3, signal, nextBatch: async () => ({ count: 3 }), save: async () => {},
    readDirectory: async url => ({ kind: "html", url, html: html([alpine], "?page=2") }),
    previous: { batchesDone: 1, failedBatches: 0,
      discovery: { candidates: [], queries: [], coverage: "", nextSteps: [] },
      directory: addDirectorySources(undefined, [report(roster)]) },
    search: async request => {
      calls++;
      assert.equal(request.directoryRows?.length, 1);
      throw new AgentPolicyError();
    },
  });
  assert.equal(calls, 1);
  assert.equal(result.stopReason, "policy");
  assert.equal(directoryCoverage(result.directory!).reviewedRows, 0);
});

test("real worker finishes accepted companies and reaches its target using a frozen independent publication after a batch refusal", async () => {
  const db = await openDB(":memory:");
  try {
    await migrate(db);
    const store = new Store(db);
    const { id } = await store.create("policy-one-source", {
      country: "指定公开市场", product: "工业冷藏设备", type: "冷库运营商", mode: "discover_contacts", target: 3,
    });
    const denied = ["Reserved Fixture Ltd", "BR-10008", "", "", "Private Fixture Site", "cold storage"];
    const companyPhases: string[] = [];
    let directoryCalls = 0;
    const runAgent: typeof agent = async (prompt, schema, _signal, _event, options) => {
      if (Object.is(schema, companyDiscoveryAgentSchema)) {
        if (!options?.directoryOnly) return schema.parse({ candidates: [candidate("https://original.example/public", alpine)],
          sourceReports: [report(roster), report(register)], queries: ["public operators"], nextSteps: ["unbound old lead"], coverage: "old broad context" });
        directoryCalls++;
        const checkpoint = (await store.run(id)).checkpoint.discoveryProgress;
        assert.equal(checkpoint.directoryFlight.batch, directoryCalls + 1);
        if (directoryCalls === 1) {
          assert.deepEqual(checkpoint.directoryFlight.alternatives, ["registry.example"]);
          assert.match(prompt, /Reserved Fixture Ltd/);
          const failure = policyRejection({ message: "Invalid prompt: request rejected by policy", codex_error_info: "invalid_prompt" });
          assert.ok(failure instanceof AgentPolicyError);
          throw failure;
        }
        assert.doesNotMatch(prompt, /Reserved Fixture Ltd|old broad context|unbound old lead|Alpine Cold Ltd/u);
        assert.equal(checkpoint.directoryFence.quarantined[0], "directory.example");
        return schema.parse({ candidates: [candidate(register, borough), candidate(register, third)],
          sourceReports: [], queries: [], nextSteps: [], coverage: "accepted separate directory package" });
      }
      const names = [alpine, borough, third];
      const row = names.find(item => prompt.includes(item[0]));
      assert.ok(row);
      assert.doesNotMatch(prompt, /Reserved Fixture Ltd/u);
      if (Object.is(schema, researchDossierSchema)) {
        companyPhases.push(row[0] + " first");
        return schema.parse({ name: row[0], country: "指定公开市场", city: row[4], aliases: [], website: "",
          websiteEvidence: { sourceUrl: "", quote: "" }, identityEvidence: "原文已存档", business: "", fit: "",
          match: "pending", depth: "incomplete", addresses: [], contacts: [], people: [], facts: [], gaps: [],
          size: "", activity: "", lastActivityDate: "", procurementRole: "", opportunity: "", opportunityBasis: null,
          score: null, grade: "待评估", assessmentQuotes: [], reasons: [], tags: [], suggestion: "" });
      }
      assert.equal(schema, contactFollowupSchema);
      companyPhases.push(row[0] + " second");
      return schema.parse({ website: "", websiteEvidence: { sourceUrl: "", quote: "" }, people: [],
        contacts: [], addresses: [], facts: [], reviews: [], reassessment: null });
    };
    const read: DirectoryReader = async url => ({
      kind: "html", url, html: url === roster ? html([denied]) : html([denied, borough, third]),
    });
    await new Worker(store, null, undefined, undefined, 1, runAgent, read).tick(id);
    const run = await store.run(id);
    assert.equal(run.status, "partial", run.summary);
    assert.match(run.summary, /去重计入目标 3\/3/u);
    assert.equal(directoryCalls, 2);
    assert.equal(companyPhases.length, 6);
    assert.deepEqual(run.checkpoint.discoveryProgress.policyBatches, [2]);
    assert.equal(run.checkpoint.discoveryProgress.stopReason, "target");
    assert.equal((await store.cards(id)).length, 3);
  } finally { await db.close(); }
});

test("restoring the refusal marker never resends its source and cannot open new pages after the refusal", async () => {
  const signal = new AbortController().signal;
  const state: DiscoveryState = { batchesDone: 11, failedBatches: 0,
    discovery: { candidates: [], queries: [], coverage: "", nextSteps: ["replace the original keywords"] },
    directory: await prepareDirectory(addDirectorySources(undefined, [report(roster), report(register)]),
      async url => ({ kind: "html", url, html: html([url === roster ? alpine : borough]) }), signal),
  };
  let saved: DiscoveryState | undefined;
  const paused = new AbortController();
  await assert.rejects(discoverHistoricalBatches({
    limit: 30, signal: paused.signal, previous: state, nextBatch: async () => ({ count: 1 }), save: async () => {},
    bookmark: async snapshot => { saved = structuredClone(snapshot); },
    readDirectory: async () => { throw Error("unexpected read"); },
    search: async request => {
      assert.equal(request.batch, 12);
      assert.equal(request.directoryRows?.[0].sourceUrl, roster);
      paused.abort(new DOMException("expired", "TimeoutError"));
      throw paused.signal.reason;
    },
  }), { name: "TimeoutError" });
  assert.equal(saved?.directoryFlight?.batch, 12);
  const calls: string[] = [];
  const result = await discoverHistoricalBatches({
    limit: 30, signal, previous: saved, recoveredPolicy: { batch: 12, scope: "request" },
    nextBatch: async () => ({ count: 1 }), save: async () => {},
    readDirectory: async () => { throw Error("opening a new page after rejection is out of scope"); },
    search: async request => {
      assert.equal(request.batch, 13);
      assert.equal(request.independent, true);
      const url = request.directoryRows![0].sourceUrl;
      calls.push(url);
      return { candidates: [candidate(url, borough)], queries: [], nextSteps: [], coverage: "" };
    },
  });
  assert.deepEqual(calls, [register]);
  assert.deepEqual(result.policyBatches, [12]);
  assert.equal(result.policyStopDetail, "no_independent_direction");
  for (const scope of ["request", "task"] as const) {
    let stops = 0;
    const unbound = await discoverHistoricalBatches({
      limit: 30, signal, previous: {...state, directory: undefined },
      nextBatch: async () => ({ count: 8 }), save: async () => {},
      search: async request => {
        assert.equal(request.batch, 12);
        throw policyRejection({ message: "Invalid prompt: rejected by policy", code: "invalid_prompt", policy_scope: scope });
      }, onTaskPolicy: () => { stops++; },
    });
    assert.equal(unbound.stopReason, "policy");
    assert.equal(unbound.policyStopDetail, scope === "task" ? "task_scope" : "unbound");
    assert.equal(stops, scope === "task" ? 1 : 0);
  }
  assert.equal(policyRejection("Invalid prompt: policy blocks the request. Do not continue this entire task.")?.scope, "task");
});
