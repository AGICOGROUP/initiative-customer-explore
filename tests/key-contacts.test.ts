import assert from "node:assert/strict";
import { test } from "node:test";
import type { agent } from "../src/agent";
import { parseResearchResult, SearchLimitError } from "../src/agent";
import { candidateReceiptKey } from "../src/company-queue";
import { buildContactCandidates } from "../src/contact-research";
import { corroboratedWorkContacts } from "../src/contact-search-plan";
import { migrate, openDB } from "../src/db";
import { companyDiscoveryAgentSchema, contactFollowupSchema, keyContactFollowupSchema, researchDossierSchema, type Dossier } from "../src/domain";
import { companyQueue } from "../src/historical-research/company-queue";
import { hasKeyContactReview, keyContactOutcome, responsiblePeople, scopedKeyContactReceipt } from "../src/key-contacts";
import { Store } from "../src/store";
import { Worker } from "../src/worker";

const empty = { people: [], contacts: [], addresses: [], facts: [], website: "",
  websiteEvidence: { sourceUrl: "", quote: "" }, reviews: [], reassessment: null };
const subject = "Fictional Pump Works Ltd";
const website = "https://fixture-pump.example/";
const team = website + "team";
const projectUrl = website + "news";
const localName = "سمير الاختبار";
const localRole = "مدير المصنع";
const localQuote = `${localName} - ${localRole}`;
const recommended = { name: localName, sourceUrl: team, authority: "management" as const,
  reason: "企业官网列为厂长，负责工厂运营", authorityQuote: localRole };
const projectQuote = `${subject} plant in Northport installed a dust collector on 2026-03-15.`;
const project = { project: "Dust collector retrofit", stage: "installed", eventDate: "2026-03-15", nextQuestion: "",
  sourceUrl: projectUrl, quote: projectQuote, scope: "dust_collection", buyer: "", deadline: "", equipment: "dust collector", location: "Northport" };
const original = (name: string) => researchDossierSchema.parse({
  ...empty, name, aliases: [], country: "隔离市场", city: "",
  match: "pending", depth: "incomplete", identityEvidence: "隔离模拟登记", business: "", fit: "", gaps: [],
  size: "", activity: "", lastActivityDate: "", procurementRole: "", opportunity: "", opportunityBasis: null,
  score: null, grade: "待评估", assessmentQuotes: [], reasons: [], tags: [], suggestion: "",
});
const publishedSite = { sourceUrl: website, quote: `${subject} official website ${website}` };
const pages = new Map([
  [website, { url: website, title: subject, text: publishedSite.quote }],
  [team, { url: team, title: `Leadership · ${subject}`, text: localQuote }],
  [projectUrl, { url: projectUrl, title: `News · ${subject}`, text: projectQuote }],
  [website + "affiliate", { url: website + "affiliate", title: "Affiliate Fixture Ltd",
    text: "Joel Example - Affiliate Fixture Ltd plant manager" }],
]);

test("same-company team header supports a locally titled plant manager, excluding an affiliate and ordinary staff", () => {
  const applicant = { name: "Jane Example", role: "Lab technician",
    quote: `${subject} · Jane Example - Lab technician`, sourceUrl: team };
  const other = { name: "Joel Example", role: "Plant manager",
    quote: "Joel Example - Affiliate Fixture Ltd plant manager", sourceUrl: website + "affiliate" };
  const d: Dossier = { ...original(subject), website, websiteEvidence: publishedSite,
    people: [{ name: localName, role: localRole, quote: localQuote, sourceUrl: team }, applicant, other] };
  assert.deepEqual(responsiblePeople(d, [], pages), []);
  assert.deepEqual(responsiblePeople(d, [recommended, { ...recommended, name: applicant.name,
    authorityQuote: applicant.role }], pages).map(p => [p.name, p.channels.length]), [[localName, 0]]);
  const call = keyContactFollowupSchema.parse({ ...empty, subject, people: d.people, projectSignals: [project] });
  const scoped = scopedKeyContactReceipt(call, d, pages)!;
  assert.deepEqual(scoped.people.map(p => p.name), [localName, applicant.name]);
  assert.equal(scoped.projectSignals?.[0]?.eventDate, "2026-03-15");
  assert.equal(scopedKeyContactReceipt({ ...call, subject: "Affiliate Fixture Ltd" }, d, pages), undefined);
});

test("verified same-subject report roles populate a lead without a personal channel or known plant fit", () => {
  const name = "Công ty Cổ phần Thiết bị Sao Chổi";
  const short = "Công ty CP Thiết bị Sao Chổi";
  const role = "Trưởng phòng Kỹ thuật";
  const person = "Trần Minh Mẫu";
  const url = "https://example-company.example/report";
  const quote = person + " – " + role;
  const finding = {subject:short, scope:"legal_entity" as const, period:"", sourceUrl:url, eventDate:"",
    category:"联系渠道" as const, claim:quote, quote,
    disclosure:{field:"role" as const,value:role,name:person,purpose:"",date:""}};
  const {disclosure: _disclosure, ...reviewed} = finding;
  const input = { ...original(name),publicReport:{name,city:"",aliases:[],report:quote,findings:[finding],reviews:[],gaps:[]},
    reportEvidence:[{ ...reviewed, finding:1, field:"role" as const, reviewBasis:"executor" as const, value:role }] };
  assert.deepEqual(responsiblePeople(input).map(p => [p.name,p.role,p.channels.length]),[[person,role,0]]);
  for (const invalid of [
    {...input,reportEvidence:[{...input.reportEvidence[0],scope:"group" as const}]},
    {...input,reportEvidence:[{...input.reportEvidence[0],reviewBasis:"source-report" as const}]},
    {...input,reportEvidence:[{...input.reportEvidence[0],subject:short+" II"}]},
  ]) assert.equal(responsiblePeople(invalid).length,0);
  const previous = role + " đã thôi chức";
  const historical = { ...finding, quote:person + " – " + previous, disclosure:{...finding.disclosure,value:previous}};
  assert.equal(responsiblePeople({...input,publicReport:{...input.publicReport,findings:[historical]},
    reportEvidence:[{...input.reportEvidence[0],quote:historical.quote,value:previous}]}).length,0);
});

test("a split representative entry recovers the exact current role and omits a historical officer", () => {
  const name = "Công ty Cổ phần Thiết bị Thiên Thạch";
  const former = { name: "Bùi Văn Mẫu", role: "Tổng giám đốc", sourceUrl: website + "old",
    quote: `${name}: Bùi Văn Mẫu - Tổng giám đốc` };
  const current = { name: "Lê Văn Mẫu", role: "Tổng Giám đốc", sourceUrl: projectUrl };
  const history = { subject:name, scope:"legal_entity" as const, period:"", sourceUrl:former.sourceUrl,
    eventDate:"", category:"联系渠道" as const, claim:former.quote, quote:former.quote,
    disclosure:{field:"role" as const,value:former.role,name:former.name,purpose:"历史职务",date:"2024-02"} };
  const finding = {...history,sourceUrl:projectUrl,claim:"公司总经理及法定代表人",quote:`Ông ${current.name}.`,
    disclosure:{...history.disclosure,value:current.role,name:current.name,purpose:"法定代表人",date:""}};
  const dossier = {...original(name),people:[former],publicReport:{name,city:"",aliases:[],report:"",
    findings:[history,finding],reviews:[],gaps:[]}};
  const source = (employer: string, title: string) => new Map([[projectUrl, {url:projectUrl,title:"",
    text:`- Tên chủ cơ sở: ${employer}\n- Địa chỉ văn phòng: Market Road\n- Người đại diện theo pháp luật của chủ cơ sở: ${finding.quote}\n- Chức vụ: ${title}. Điện thoại: recorded company switchboard`}]]);
  assert.deepEqual(responsiblePeople(dossier,[],source(name,current.role)).map(p=>[p.name,p.role]),[[current.name,current.role]]);
  assert.deepEqual(responsiblePeople(dossier,[],source(name + " II",current.role)),[]);
  assert.deepEqual(responsiblePeople(dossier,[],source(name,"Phó " + current.role)),[]);
});

test("dated succession chooses only the latest chief executive and preserves a distinct deputy", () => {
  const position = (name:string, role:string, date:string) => ({name,role,sourceUrl:projectUrl,
    quote:`${subject}: ${name} - ${role}\nEffective ${date}`});
  const old = position("Ari Example", "General Manager", "2024-05-01");
  const current = position("Blair Example", "General Manager", "2026-05-01");
  const deputy = position("Casey Example", "Deputy Director", "2025-05-01");
  const base = original(subject);
  assert.deepEqual(responsiblePeople({...base,people:[old,current,deputy]}).map(p=>p.name),
    [current.name,deputy.name]);
  assert.deepEqual(responsiblePeople({...base,people:[old,{...current,quote:current.quote.split("\n")[0]}]}),[]);
});

test("only source-confirmed replacement resolves an unscoped procurement appointment conflict", () => {
  const role = "Procurement Manager";
  const former = {name:"Parker Example",role,sourceUrl:website+"old",
    quote:`${subject} - Parker Example - ${role} - 2025-05-01 procurement notice`};
  const appointed = {name:"Quinn Example",role,sourceUrl:website+"appointment"};
  const result = (suffix:string, first=former) => {
    const later = {...appointed,quote:`${subject} - ${appointed.name} - ${role} - ${suffix}`};
    const originals = new Map([first,later].map(p=>[p.sourceUrl,{title:subject,text:p.quote}]));
    return responsiblePeople({...original(subject),people:[first,later]},[],originals).map(p=>p.name);
  };
  assert.deepEqual(result("appointed on 2026-01-20, replacing Parker Example as the only Procurement Manager"),[appointed.name]);
  assert.deepEqual(result("2026-01-20 appointment"),[]);
  assert.equal(result("2026-01-20 appointment",{...former,quote:former.quote+" at the North plant"}).length,2);
  assert.equal(result("proposed appointment on 2099-01-20, replacing Parker Example").includes(former.name),true);
});

test("a multi-line supplier contact distinguishes the named work phone, shared mailbox, another company and an expired notice", () => {
  const alias = "Fictional Pump Workshops";
  const person = {name:"Vic Example",role:"Procurement Manager",sourceUrl:projectUrl,kind:"person" as const,
    channel:"020 7946 0136",status:"待核实"};
  const idQuote = `Company name: ${subject} (also called ${alias})`;
  const office = {name:"Purchasing desk",role:"Supplier enquiries",sourceUrl:projectUrl,kind:"department" as const,
    channel:"procurement@fixture-pump.example",status:"已核实"};
  const dossier = {...original(subject),aliases:[alias],contacts:[office],unverifiedContacts:[person],
    facts:[{kind:"fact" as const,category:"主体与地点" as const,claim:idQuote,quote:idQuote,sourceUrl:website,eventDate:""}]};
  const originals = (owner:string, head:string, preface = "", id = idQuote) => new Map([
    [website,{url:website,title:subject,text:id,links:[]}],
    [projectUrl,{url:projectUrl,title:"Supplier notice",links:[],
      text:`${preface}\nBusiness contact:\n\nPurchasing department - ${owner}\n\n${head}\n\n• Phone: ${person.channel}\n\n• Email: ${office.channel}` }],
  ]);
  const head = `Mr. ${person.name} - ${person.role}`;
  const scoped = corroboratedWorkContacts(dossier,originals(alias,head));
  assert.equal(scoped.contacts.find(p=>p.name===person.name)?.channel,person.channel);
  assert.equal(scoped.contacts.find(p=>p.channel===office.channel)?.kind,"department");
  const inline = new Map([[projectUrl,{url:projectUrl,title:subject,links:[],
    text:`${subject} - ${person.name} - ${person.role}\nWork phone: ${person.channel}`}]]);
  const specialist = keyContactFollowupSchema.parse({...empty,subject,contacts:[person]});
  assert.equal(scopedKeyContactReceipt(specialist,dossier,inline)?.contacts[0]?.channel,person.channel);
  const otherNumber = "+1 202 555 0141";
  const separate = originals(alias,head);
  separate.get(projectUrl)!.text = `Business contact:\n${subject}\n${head}\n\nPhone: ${person.channel}`;
  assert.equal(scopedKeyContactReceipt(specialist,dossier,separate)?.contacts.length,0);
  const sharedLine = originals(alias,head);
  sharedLine.get(projectUrl)!.text =
    `Contact details:\n${subject}\n${head}\n\nPhone: ${person.channel}\nThe phone above is the shared company switchboard, not a personal line.\n\n${subject} - ${person.name} - ${person.role}\nWork phone: ${otherNumber}`;
  const raw = {...specialist,contacts:[person,{...person,channel:otherNumber}]};
  const reclassified = scopedKeyContactReceipt(raw,dossier,sharedLine)?.contacts ?? [];
  assert.deepEqual(reclassified.map(c=>[c.kind,c.channel]),[["general",person.channel],["person",otherNumber]]);
  const rechecked = corroboratedWorkContacts({...dossier,contacts:reclassified},sharedLine);
  assert.equal(rechecked.contacts.find(c=>c.channel===person.channel)?.kind,"general");
  assert.equal(rechecked.contacts.find(c=>c.channel===otherNumber)?.kind,"person");
  const sameNameAffiliate = originals(alias + " East",head);
  for (const pages of [sameNameAffiliate, originals(alias,"Mr. Sal Example - Procurement Manager"),
    originals(alias,head,"Closing date: 2020-01-01"), originals(alias,head,"","A different employer"),
    originals(alias,head,"",idQuote.replace(alias,alias+" East"))]) {
    const checked = corroboratedWorkContacts(dossier,pages);
    assert.equal(checked.contacts.filter(p=>p.kind==="person").length,0);
    assert.equal(checked.unverifiedContacts?.length,1);
  }
});

test("worker specializes once, keeps evidence on hits and failures, and reuses archived and in-flight attempt checkpoints", async () => {
  const db = await openDB(":memory:");
  try {
    await migrate(db);
    const store = new Store(db);
    const cases = [subject, "Empty Fixture Ltd", "Error Fixture Ltd", "Interrupted Fixture Ltd", "Limit Fixture Ltd", "Malformed Fixture Ltd", "Crossed Fixture Ltd"];
    const input = { mode: "contacts", country: "隔离市场", product: "工业泵", target: cases.length, minutes: 10,
      contactCompanies: cases.map(name => ({ name, location: "", website: "" })) };
    const run = await store.create("key-contact-worker-fixture", input);
    const keys = buildContactCandidates(input.contactCompanies).map(candidateReceiptKey);
    await store.archiveSubmission(run.id, keys[3], original(cases[3]));
    await store.archiveContactFollowup(run.id, keys[3], contactFollowupSchema.parse(empty));
    await db.query("UPDATE runs SET status='running' WHERE id=$1", [run.id]);
    const racing = await Promise.all([1, 2].map(() => store.claimKeyContactResearch(run.id, keys[3], 30_000)));
    assert.equal(racing.filter(Boolean).length, 1);
    assert.equal(await store.finishKeyContactResearch(run.id, keys[3], "stale-claim", undefined), false);
    await db.query("UPDATE runs SET status='queued' WHERE id=$1", [run.id]);
    const attempts: string[] = [];
    const submit: typeof agent = async (prompt, schema, _signal, _event, options) => {
      const name = cases.find(item => prompt.includes(item))!;
      assert.ok(name, prompt);
      assert.ok(options?.delegateCompany);
      if (Object.is(schema, researchDossierSchema)) {
        const worker = { name: "Jane Example", role: "Lab technician",
          quote: `${subject} - Jane Example - Lab technician`, sourceUrl: website };
        return schema.parse(name === subject
          ? { ...original(name), website, websiteEvidence: publishedSite, people: [worker] }
          : original(name));
      }
      if (Object.is(schema, contactFollowupSchema)) return schema.parse(empty);
      assert.equal(schema, keyContactFollowupSchema);
      attempts.push(name);
      assert.equal(options?.keyContactSubject, name);
      if (name === cases[5]) return schema.parse(empty);
      if (name === cases[6]) return schema.parse({ ...empty, subject: "Wrong Corporation" });
      if (name === cases[2]) throw Error("simulated specialist failure");
      if (name === cases[4]) throw new SearchLimitError(40, { ...empty, subject: name });
      return schema.parse(name === subject ? {
        ...empty, subject: name, people: [{ name: localName, role: localRole, sourceUrl: team, quote: localQuote }],
        keyContactRecommendations: [recommended], projectSignals: [project],
        facts: [{ kind: "fact", category: "业务与设备场景", claim: "同一工厂已安装除尘设备",
          quote: projectQuote, sourceUrl: projectUrl, eventDate: "2026-03-15" }],
        reviews: [{ url: team, outcome: "read", detail: "官网具名领导名单" }],
      } : { ...empty, subject: name });
    };
    const worker = new Worker(store, null, undefined, undefined, 1, submit, undefined, () => async url => {
      const page = pages.get(url);
      if (!page) throw Error("public fixture did not define that page");
      return { ...page, links: [], text: page.text + (url === website ? `\n${subject} - Jane Example - Lab technician` : "") };
    });
    await worker.tick(run.id);
    assert.deepEqual(attempts.sort(), cases.filter((_, i) => i !== 3).sort());
    const cards = await store.cards(run.id) as { dossier: Dossier }[];
    const byName = new Map(cards.map(card => [card.dossier.name, card.dossier]));
    const verified = byName.get(subject)!;
    assert.equal(verified.keyContacts?.people[0]?.name, localName);
    assert.equal(verified.keyContacts?.specialist, "completed");
    assert.equal(verified.website, website);
    assert.ok(verified.sourceReviews?.some(r => r.url === team));
    assert.ok(verified.facts.some(f => f.quote === projectQuote));
    assert.ok([...(verified.projectSignals ?? []), ...(verified.unverifiedProjectSignals ?? [])].some(p => p.eventDate === "2026-03-15"));
    assert.equal(byName.get(cases[1])?.keyContacts?.specialist, "unverified_sources");
    for (const name of cases.slice(2)) assert.equal(byName.get(name)?.keyContacts?.status, "incomplete");
    for (const i of [5, 6]) {
      assert.equal(byName.get(cases[i])?.keyContacts?.specialist, "format_error");
      const saved = await store.keyContactResearch(run.id, keys[i]);
      assert.equal(saved?.state === "failed" && saved.reason, "format_error");
      assert.equal(saved?.attempt, 1);
    }

    const resumed = "f85377b5-2726-4a66-84eb-7aa53be4490a";
    await store.finish(run.id, "partial", "模拟最后档案保存之前的续跑");
    await store.checkpoint(run.id, { ...(await store.run(run.id)).checkpoint, done: [] });
    await store.ensureRun(resumed, (await store.run(run.id)).input, run.id);
    assert.equal((await store.keyContactResearch(resumed, keys[0]))?.state, "submitted");
    assert.equal((await store.keyContactResearch(resumed, keys[3]))?.state, "started");
    await worker.tick(resumed);
    assert.equal(attempts.length, cases.length - 1 + 5);
    for (const i of [2, 3, 4, 5, 6]) assert.equal((await store.keyContactResearch(resumed, keys[i]))?.attempt, 2);
    assert.equal((await store.keyContactResearch(resumed, keys[0]))?.attempt, 1);
    assert.equal((await store.keyContactResearch(resumed, keys[1]))?.attempt, 1);
    await store.finish(resumed, "partial", "第二次已经耗尽");
    const last = "f85377b5-2726-4a66-84eb-7aa53be4490b";
    await store.ensureRun(last, (await store.run(resumed)).input, resumed);
    await worker.tick(last);
    assert.equal(attempts.length, cases.length - 1 + 5);
    const copied = (await store.cards(resumed) as { dossier: Dossier }[]).find(c => c.dossier.name === subject);
    assert.equal(copied?.dossier.keyContacts?.people[0]?.name, localName);
  } finally { await db.close(); }
});

test("a slow specialist overlaps discovery after baseline writeback and cannot erase or double-count at deadline", async () => {
  const db = await openDB(":memory:");
  try {
    await migrate(db);
    const store = new Store(db);
    const first = "Fixture Primary Ltd";
    const second = "Fixture Replacement Ltd";
    const input = { mode: "discover_contacts", country: "隔离市场", product: "工业泵", target: 2, minutes: 10 };
    const run = await store.create("key-contact-deadline-fixture", input);
    const deadline = Date.now() + 5000;
    const started = Promise.withResolvers<void>();
    const discovered = new Set<string>();
    const specialistCalls: string[] = [];
    let overlapping = false;
    const agentFixture: typeof agent = async (prompt, schema, signal) => {
      if (Object.is(schema, companyDiscoveryAgentSchema)) {
        const name = discovered.size ? second : first;
        if (name === second && !discovered.has(second)) {
          await Promise.race([started.promise, new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }))]);
          signal.throwIfAborted();
          overlapping = true;
        }
        if (discovered.has(name)) return schema.parse({ candidates: [], coverage: "目录及后续方向", queries: ["模拟空目录"], nextSteps: [], sourceReports: [] });
        discovered.add(name);
        return schema.parse({
          candidates: [{ name, location: "", website: "", reason: "运营企业公开登记", lead: null,
            discoveryRecord: { legalName: name, registry: "", registrationId: "",
              evidence: [{ sourceUrl: website, quote: name + " produces industrial pumps", basis: "original", supports: "both" }] } }],
          coverage: "模拟两处独立目录", queries: ["模拟登记搜索"], nextSteps: ["第二地区｜公开运营公司｜本地目录"], sourceReports: [],
        });
      }
      const name = prompt.includes(second) ? second : first;
      if (Object.is(schema, researchDossierSchema)) return schema.parse({
        ...original(name), match: "matched", business: "manufactures industrial pumps",
        facts: [{ category: "业务与设备场景", kind: "fact", quote: name + " produces industrial pumps",
          claim: "制造工业泵", eventDate: "", sourceUrl: website }],
      });
      if (Object.is(schema, contactFollowupSchema)) return schema.parse(empty);
      assert.equal(schema, keyContactFollowupSchema);
      specialistCalls.push(name);
      const prior = (await store.cards(run.id) as { dossier: Dossier }[]).find(c => c.dossier.name === name);
      assert.ok(prior?.dossier.facts.some(f => f.claim === "制造工业泵"));
      started.resolve();
      return new Promise((_, reject) => {
        if (signal.aborted) reject(signal.reason);
        else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    };
    await new Worker(store, null, undefined, deadline, 10, agentFixture, undefined,
      () => async url => ({ url, title: "Isolated industrial register",
        text: `${first} produces industrial pumps\n${second} produces industrial pumps`, links: [] })).tick(run.id);
    assert.ok(overlapping, "second discovery batch must proceed while the specialist is waiting");
    const cards = await store.cards(run.id) as { dossier: Dossier }[];
    assert.equal(cards.length, 2);
    assert.ok(cards.every(c => c.dossier.facts.some(f => f.claim === "制造工业泵")));
    assert.ok(cards.every(c => c.dossier.keyContacts?.status === "incomplete"));
    assert.equal(cards.find(c => c.dossier.name === first)?.dossier.keyContacts?.specialist, "timed_out");
    assert.equal(cards.find(c => c.dossier.name === second)?.dossier.keyContacts?.specialist, "not_started");
    assert.deepEqual(specialistCalls, [first]);
    assert.equal((await store.events(run.id)).filter(e => e.kind === "customer").length, 2);
    assert.equal((await store.run(run.id)).status, "partial");
  } finally { await db.close(); }
});

test("opportunistic supplementary work stays within ten lanes and yields to the absence of baseline capacity", async () => {
  const controller = new AbortController();
  const baseline = Promise.withResolvers<void>();
  const addon = Promise.withResolvers<void>();
  let active = 0;
  let max = 0;
  let completed = 0;
  const queue = companyQueue([], async () => {
    max = Math.max(max, ++active);
    await baseline.promise;
    active--;
    completed++;
  }, controller.signal, 10);
  const candidates = Array.from({ length: 12 }, (_, i) => ({ name: `Fixture ${i}`, website: "", reason: "", lead: null }));
  queue.submit(candidates.slice(0, 8));
  assert.equal(queue.tryBackground(async () => {
    max = Math.max(max, ++active);
    await addon.promise;
    active--;
  }), true);
  await Promise.resolve();
  queue.submit(candidates.slice(8));
  assert.equal(active, 10);
  assert.equal(queue.tryBackground(async () => assert.fail("must not start another specialty")), false);
  baseline.resolve();
  while (completed < candidates.length) await new Promise(resolve => setImmediate(resolve));
  assert.equal(active, 1, "all baseline work finished while optional work remains");
  addon.resolve();
  await queue.drain();
  assert.equal(max, 10);
});

test("an independently scoped receipt can restore only a missing subject without another dispatch", () => {
  const valid = {
    ...empty,
    facts: [{ category: "业务与设备场景", kind: "fact", claim: "已读公告", quote: projectQuote, sourceUrl: projectUrl, eventDate: "" }],
    reviews: [{ url: projectUrl, outcome: "read", detail: "reading recorded" }],
  };
  let count = 0;
  const binding = { subject, restored: () => count++ };
  assert.equal(parseResearchResult(keyContactFollowupSchema, valid, () => {}, undefined, binding).subject, subject);
  assert.throws(() => parseResearchResult(keyContactFollowupSchema, empty, () => {}, undefined, binding));
  assert.throws(() => parseResearchResult(keyContactFollowupSchema, { ...valid, subject: "" }, () => {}, undefined, binding));
  assert.equal(parseResearchResult(keyContactFollowupSchema, { ...valid, subject: "Other Operator" },
    () => {}, undefined, binding).subject, "Other Operator");
  assert.equal(count, 1);
});

test("only new generations reclaim technical work; legacy policy or unknown failures stay closed", async () => {
  const db = await openDB(":memory:");
  try {
    await migrate(db);
    const store = new Store(db);
    const input = { mode: "contacts", country: "Test", product: "Pumps", minutes: 20, target: 2, contactCompanies: [{ name: "Lease Fixture", location: "", website: "" }] };
    const run = await store.create("key-contact-lease-fixture", input);
    const cases = ["legacy-format", "unknown", "policy", "leased"];
    for (const name of cases)
      await store.archiveSubmission(run.id, name, original(name));
    await db.query("UPDATE runs SET status='running' WHERE id=$1", [run.id]);
    const token = await store.claimKeyContactResearch(run.id, "leased", 5);
    assert.ok(token);
    for (const name of cases.slice(0,3)) {
      await db.query("UPDATE research_submissions SET key_contact_research=$3 WHERE run_id=$1 AND candidate_name=$2",
        [run.id, name, { state: "failed", ...(name === "policy" ? { reason: "policy_blocked" } : {}) }]);
    }
    await store.event(run.id, "key_contact_error", "missing subject", {
      candidateKey: "legacy-format", data: { error: '[{"code":"invalid_type","path":["subject"]}]' },
    });
    assert.equal(await store.claimKeyContactResearch(run.id, "leased", 30_000), undefined);
    await store.finish(run.id, "partial", "");
    const resumed = "f85377b5-2726-4a66-84eb-7aa53be4490c";
    await store.ensureRun(resumed, (await store.run(run.id)).input, run.id);
    await db.query("UPDATE runs SET status='running' WHERE id=$1", [resumed]);
    assert.ok(await store.claimKeyContactResearch(resumed, "legacy-format", 30_000));
    assert.ok(await store.claimKeyContactResearch(resumed, "leased", 30_000));
    assert.equal(await store.claimKeyContactResearch(resumed, "unknown", 30_000), undefined);
    assert.equal(await store.claimKeyContactResearch(resumed, "policy", 30_000), undefined);
    assert.equal(await store.finishKeyContactResearch(resumed, "leased", token), false);
    const receipt = keyContactFollowupSchema.parse({ ...empty, subject: "partial" });
    await db.query(`INSERT INTO research_submissions(run_id,candidate_name,submission,key_contact_research)
      VALUES($1,'partial',$2,$3)`, [resumed, original("partial"), { state: "submitted", receipt, interrupted: true }]);
    const partial = await store.claimKeyContactResearch(resumed, "partial", 30_000);
    assert.ok(partial);
    assert.ok(await store.finishKeyContactResearch(resumed, "partial", partial, undefined, false, "format_error"));
    assert.deepEqual((await store.keyContactResearch(resumed, "partial"))?.receipt, receipt);

  } finally { await db.close(); }
});


test("a company name in a product list is not evidence that its leaders or channels were checked", () => {
  const catalogue = website + "products";
  const officialContact = website + "contact";
  const directory = "https://industry.example/annuaire";
  const notice = "https://public.example/procurement/3";
  const company = { ...original(subject), website, websiteEvidence: publishedSite };
  const quote = `${subject} · ${localName} · ${localRole}`;
  const contactQuote = `${subject} · Courriel : enquiries@example.test`;
  const pages = new Map([
    [catalogue, { url: catalogue, title: `Catalogue contact · ${subject}`,
      text: `${subject} · Ciment CPJ 45. Contact de l'éditeur : support@catalogue.test` }],
    [directory, { url: directory, title: "Association catalogue",
      text: `${subject} · Product CPJ 45\n${contactQuote}\nOther Company telephone: +212 555 010 111` }],
    [team, { url: team, title: `Leadership · ${subject}`, text: localQuote }],
    [officialContact, { url: officialContact, title: "Nous contacter", text: contactQuote }],
    [notice, { url: notice, title: "Avis de marché", text: quote }],
  ]);
  const reviewed = (url: string, extra: Partial<ReturnType<typeof contactFollowupSchema.parse>> = {}) =>
    contactFollowupSchema.parse({ ...empty, reviews: [{ url, outcome: "read",
      detail: "已查该公司的个人联系方式及任职" }], ...extra });
  for (const url of [catalogue, directory]) {
    const supported = hasKeyContactReview(reviewed(url), company, pages);
    assert.equal(supported, false);
    assert.equal(keyContactOutcome([], supported ? "completed" : "unverified_sources").directStatus, "unknown");
  }
  assert.equal(hasKeyContactReview(reviewed(directory, { facts: [{ kind: "fact", category: "联系渠道",
    claim: "其他企业电话", quote: "Other Company telephone: +212 555 010 111",
    sourceUrl: directory, eventDate: "" }] }), company, pages), false);
  assert.equal(hasKeyContactReview(reviewed(directory, { facts: [{ kind: "fact", category: "联系渠道",
    claim: "Centrale 通用邮箱", quote: contactQuote, sourceUrl: directory, eventDate: "" }] }), company, pages), true);
  assert.equal(hasKeyContactReview(reviewed(officialContact), company, pages), true);
  assert.equal(hasKeyContactReview(reviewed(team, { people: [{ name: localName,
    role: localRole, sourceUrl: team, quote: localQuote }] }), company, pages), true);
  assert.equal(hasKeyContactReview(reviewed(notice, { people: [{ name: localName,
    role: localRole, sourceUrl: notice, quote }] }), company, pages), true);
  assert.equal(hasKeyContactReview(reviewed(notice, { people: [{ name: localName,
    role: localRole, sourceUrl: notice, quote: "仅回执自述，无正文支持" }] }), company, pages), false);
  assert.equal(hasKeyContactReview(reviewed(officialContact), company, new Map()), false);
});
