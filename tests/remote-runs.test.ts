import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import ExcelJS from "exceljs";
import { customerSummaries } from "../src/customer-summary";
import { customerWorkbook } from "../src/customer-workbook";
import { migrate, openDB } from "../src/db";
import { prepareDossier, type Dossier } from "../src/domain";
import { RemoteRuns, remoteResult } from "../src/remote-runs";
import { Store } from "../src/store";

test("a partial remote Pro delivery retains the verified company fields through the dynamic workbook", async () => {
  const db = await openDB(":memory:");
  try {
    await migrate(db);
    const remote = new RemoteRuns(db);
    await remote.migrate();
    const run = await new Store(db).create("remote-pro-partial", {country:"摩洛哥",product:"水泥设备"});
    const claim = await remote.claim("fixture");
    const name = "Ciment Témoin S.A.";
    const website = "https://cement.example/";
    const sourceUrl = website + "public/company";
    const headquarters = "621 boulevard Panoramique, Casablanca";
    const proof = (field: NonNullable<Dossier["disclosures"]>[number]["field"], value: string, purpose = "") =>
      ({field,value,purpose,sourceUrl,quote:name + " " + value,subject:name,originalRead:true as const,name:"",date:""});
    const base = prepareDossier({name,country:"摩洛哥",city:"Casablanca",identityEvidence:"公开法人原文",
      website:"https://parent.example/",aliases:[],business:"",fit:"",match:"pending",depth:"incomplete",
      addresses:[],contacts:[],size:"",activity:"",lastActivityDate:"",procurementRole:"",opportunity:"",
      score:null,grade:"待评估",reasons:[],tags:[],suggestion:"",facts:[],gaps:[]});
    const regionalPlant = {id:"north",site:headquarters,date:"",process:"grinding",capacity:"",sourceUrl,
      quote:"Ciment Témoin S.A. operates the grinding unit at " + headquarters,status:"operating" as const};
    const d: Dossier = {...base,researchStatus:"Pro 已调查",addresses:[{type:"总部",address:headquarters,sourceUrl}],
      discoveryResult:{status:"source-supported",evidence:[],registrationKey:"ICE:sample",facilities:[regionalPlant]},
      disclosures:[proof("website",website),{...proof("office","contact@cement.example"),officialCompanyChannel:true},
        {...proof("business","母公司集团画像","公开企业画像"),subject:"Parent S.A."},
        proof("business","摩洛哥水泥与熟料生产","公开企业画像"),
        {...proof("office","sales@parent.example"),subject:"Parent S.A."},
        {...proof("profileFact","前任采购经理","历史职务披露"),name:"Redacted Former Officer"}],
      keyContacts:{status:"found",specialist:"not_needed",people:[
        {name:"Redacted A",role:"Directeur des Achats",sourceUrl,quote:"Redacted A, Directeur des Achats",reason:"官网管理名单",
          channels:[{kind:"person",name:"Redacted A",role:"Directeur des Achats",sourceUrl,status:"已核实",channel:"person.a@cement.example"}]},
        {name:"Redacted B",role:"Directeur Technique",sourceUrl,quote:"Redacted B, Directeur Technique",reason:"官网管理名单",channels:[]},
      ]}};
    const cards = [{id:randomUUID(),run_id:run.id,created_at:"2026-12-09T00:00:00Z",relation:"新增",profile:null,dossier:d}];
    const bytes = await customerWorkbook(cards, true);
    const delivery = remoteResult.parse(JSON.parse(JSON.stringify({owner:"fixture",attempt:claim.attempt,status:"partial",
      summary:"原件已核，部分字段待补",cards,excel:bytes.toString("base64"),sha256:createHash("sha256").update(bytes).digest("hex")})));
    assert.equal(await remote.publish(run.id,delivery),true);
    const saved = await remote.cards(run.id);
    assert.deepEqual(saved[0].dossier.discoveryResult,d.discoveryResult);
    assert.deepEqual(saved[0].dossier.keyContacts,d.keyContacts);
    const [view] = customerSummaries(saved as typeof cards);
    assert.equal(view.resultWebsite,website);
    assert.equal(view.explicitProfile,"摩洛哥水泥与熟料生产");
    assert.deepEqual(view.resultOfficeEmails,["contact@cement.example"]);
    assert.deepEqual(view.sites,[headquarters]);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Uint8Array.from(await customerWorkbook(saved as typeof cards,true)).buffer);
    const sheet = wb.worksheets[0];
    assert.equal(sheet.getCell("E2").hyperlink,website);
    assert.equal(sheet.getCell("F2").text,"contact@cement.example");
    assert.equal(sheet.getCell("J2").text,"person.a@cement.example");
    assert.equal(sheet.getCell("K2").text,"Redacted B");
    assert.equal(sheet.getCell("N2").text,"未核实");
    assert.match(sheet.getCell("O2").text,/^摩洛哥水泥与熟料生产/);
    assert.equal(sheet.getCell("Q2").text,headquarters);
    assert.match(sheet.getCell("U2").text,/Redacted Former Officer/);
    assert.equal((await remote.result(run.id))?.excel,delivery.excel);
  } finally {
    await db.close();
  }
});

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
