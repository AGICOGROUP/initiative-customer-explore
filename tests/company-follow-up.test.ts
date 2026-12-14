import assert from "node:assert/strict";
import test from "node:test";
import type { Dossier } from "../src/domain";
import { migrate, openDB } from "../src/db";
import { applyFollowUp, CompanyFollowUp, completeness, verifyContactOriginals, verifyFollowUp, verifiedSiteOperator, verifyStaffBlocks } from "../src/company-follow-up";
import { customerWorkbook } from "../src/customer-workbook";
import { parseCodexContactReceipt, reportedOfficeEmail } from "../src/codex-contact-follow-up";
import { parsePublicHtml } from "../src/evidence";
import { operatorNoticeLinks } from "../src/site-operator-evidence";
import type { Finding } from "../src/deepseek-follow-up";
import { customerSummaries } from "../src/customer-summary";
import { randomUUID } from "node:crypto";

const website = "https://calibration-industries.example";
const base = {
  id: "company-a", run_id: "run-a", dossier: {
    name: "Calibration Industries Ltd", country: "Canada", city: "Hamilton", website,
    fit: "", size: "", grade: "待评估", activity: "", lastActivityDate: "", procurementRole: "", opportunity: "",
    aliases: [], identityEvidence: "", business: "", score: null, match: "pending", depth: "incomplete", reasons: [],
    tags: [], suggestion: "", facts: [], addresses: [], contacts: [], gaps: [],
  } satisfies Dossier,
};
const person = "Calibration Industries Ltd: Alexis Martin, Plant Manager, alexis.martin@calibration-industries.example";
const office = "Calibration Industries Ltd: Hamilton office, switchboard +1 613 555 0189.";
const address = "Calibration Industries Ltd: 150 Forge Road, Hamilton, Canada.";
const profile = "Calibration Industries Ltd manufactures industrial valves and pressure-control fittings.";

test("independently read public channels survive a missing model field and reach cards and Excel separately",async () => {
  const card={...base,dossier:{...base.dossier,website:""}};
  const portal=parsePublicHtml("https://portal.calibrationindustries.example/",`
    <title>Customer portal | BY Calibration Industries</title><p>Welcome to the customer portal.</p>
    <a href="tel:+16135550189">Sales department: +1 (0613) 555 0189</a>`);
  const hiring=parsePublicHtml("https://jobs.example/current",`
    <title>Hamilton : Calibration Industries recrute</title>
    <p>Pour cette offre de recrutement, <a href="mailto:recrute@calibrationindustries.example?subject=offer">recrute@calibrationindustries.example</a></p>`);
  const directory=parsePublicHtml("https://association.example/members",`
    <title>Our members</title><p>Calibration Industries <a href="https://calibrationindustries.example">https://calibrationindustries.example</a> Other member</p>`);
  const company=parsePublicHtml("https://business.example/calibration",`
    <title>Calibration Industries Ltd – Hamilton</title><p>Hamilton. E-mail : contact@calibrationindustries.example</p>`);
  assert.deepEqual(verifyContactOriginals(card.dossier,[directory],true),[]);
  assert.deepEqual(verifyContactOriginals(card.dossier,[{...company,title:"Calibration Industries Ltd – Toronto",text:"Toronto. E-mail : contact@calibrationindustries.example"}],true),[]);
  const portalOnly=verifyContactOriginals(card.dossier,[portal],true);
  assert.equal(portalOnly.find(item=>item.field==="officePhone")?.value,"+16135550189");
  const verified=verifyContactOriginals(card.dossier,[portal,hiring,directory,company],true);
  const applied=applyFollowUp(card,verified.map(item=>({...item,workbenchFill:true})));
  const row=customerSummaries([applied.card])[0];
  assert.equal(new URL(row.contactFillWebsite).hostname,"calibrationindustries.example",JSON.stringify({directory,verified}));
  assert.equal(row.websiteKind,"协会名录披露官网");
  assert.deepEqual(row.contactFillOfficeEmails,["contact@calibrationindustries.example"]);
  assert.equal(row.routingChannels.length,2);
  assert.equal(row.contacts.length,0);
  const {default:ExcelJS}=await import("exceljs");
  const workbook=new ExcelJS.Workbook();
  await workbook.xlsx.load(await customerWorkbook([applied.card]) as never);
  const sheet=workbook.getWorksheet("客户清单")!;
  assert.equal(sheet.getCell("F2").text,"contact@calibrationindustries.example");
  assert.match(sheet.getCell("Q2").text,/\+16135550189[\s\S]*recrute@calibrationindustries\.example/u);
  assert.equal(sheet.getCell("I2").text,"未核实");
  const recruiting=verified.find(item=>item.value.startsWith("recrute@"))!;
  const duplicate=applyFollowUp(applied.card,[{...recruiting,sourceUrl:"https://second-source.example/post",
    value:recruiting.value.toUpperCase(),routing:{owner:card.dossier.name,instruction:"招聘部"}}]);
  assert.deepEqual(duplicate.changedFields,[]);
  assert.equal(customerSummaries([duplicate.card])[0].routingChannels.length,2);
});

test("a current official committee roster retains names with no published channel",()=> {
  const page = parsePublicHtml(website+"/fr/comite-de-direction",`
    <title>Comité de Direction | Calibration Industries</title>
    <section><div><h3>Alba Test</h3><p>Directrice des Achats</p></div></section>
    <section><div><h3>Alexis Martin</h3><p>Directeur Technique</p></div></section>
    <section>Unrelated Foundry SARL, filiale<div><h3>Robin Fraser</h3><p>Directeur Technique</p></div></section>`);
  const fields=verifyContactOriginals(base.dossier,[page],true);
  assert.deepEqual(fields.map(item=>[item.field,item.name]),[["person","Alba Test"],["person","Alexis Martin"]]);
  assert.deepEqual(verifyContactOriginals({...base.dossier,website:""},[page],true),[]);
});

test("a company email from two published indexes remains a lead when the official source is temporarily unreadable",()=>{
  const sourceUrl=website+"/contact";
  const corroborationUrl="https://business.example/calibration";
  const value="contact@calibration-industries.example";
  const quote="For requests, E-mail: "+value;
  const second=base.dossier.name+" Hamilton. E-mail: "+value;
  const item={company_id:base.id,company_name:base.dossier.name,company_email:value,website:null,switchboard:null,address:null,
    field_evidence:{website:[],switchboard:[],address:[],company_email:[
      {url:sourceUrl,quote,published_at:null},{url:corroborationUrl,quote:second,published_at:null},
    ]},contacts:[],visited_urls:[sourceUrl,corroborationUrl],gaps:[]};
  const receipt=parseCodexContactReceipt(JSON.stringify([item]),base.id,base.dossier.name);
  assert.equal(reportedOfficeEmail(receipt,base.dossier,item.visited_urls,[{url:sourceUrl,reason:"HTTP 451"}]),undefined);
  const report=reportedOfficeEmail(receipt,base.dossier,item.visited_urls,[{url:sourceUrl,reason:"EPROTO"}]);
  assert.equal(report?.value,value);
  const applied=applyFollowUp(base,[{field:"officeEmail",value,sourceUrl,quote,entityQuote:base.dossier.name,name:"",role:"",
    indexedOfficeEmail:{url:corroborationUrl,quote:second},routing:{owner:base.dossier.name,instruction:"公邮线索（公开索引双来源，原页待复核）"}}]);
  const row=customerSummaries([applied.card])[0];
  assert.deepEqual(row.contactFillOfficeEmails,[]);
  assert.equal(row.routingChannels[0]?.recordKey,corroborationUrl);
  assert.equal(row.routingChannels[0]?.reviewBasis,"indexed-cross-reference");
});

test("a verified corporate site can prove a committee appointment and a labelled commercial mailbox on an alternate domain",()=>{
  const company = "Calibration Industries";
  const team=parsePublicHtml(website+"/management-team",`
    <title>Management Team | ${company}</title><p>Alexis Martin Director of Procurement</p>`);
  const bio=parsePublicHtml(website+"/alexis-martin",`
    <title>Alexis Martin | ${company}</title><p>Alexis Martin was appointed Director of Procurement of ${company}.</p>`);
  const commercial=parsePublicHtml(website+"/contact",`
    <title>${company} | Hamilton</title><p>Sales department: <a href="mailto:commercial@second-domain.example">commercial@second-domain.example</a></p>`);
  const fields=verifyContactOriginals(base.dossier,[team,bio,commercial],true);
  assert.ok(fields.some(item=>item.field==="person" && item.name==="Alexis Martin"));
  assert.ok(fields.some(item=>item.value==="commercial@second-domain.example" && item.routing));
  assert.ok(!fields.some(item=>item.field.startsWith("person") && item.field!=="person"));
  assert.deepEqual(verifyContactOriginals({...base.dossier,website:""},[team,bio,commercial],true),[]);
});

test("a first-party legal profile identifies a discovery name without a legal suffix",()=>{
  const subject = "Calibration Industries";
  const dossier = {...base.dossier,name:subject,city:"Hamilton",website:""};
  const document = (path:string, body:string) => parsePublicHtml(website+path,`
    <title>${subject} | Hamilton</title>
    <script type="application/ld+json">${JSON.stringify({"@type":"Organization",name:subject,url:website})}</script>
    ${body}`);
  const profile = document("/fiche-technique",`<p>Nom ${subject} Siège social 150 Forge Road 20260 Hamilton
    Site web ${website} Forme juridique Société Anonyme</p>`);
  const contact = document("/contact",`<p>Siège social <a href="mailto:contact@company-office.example">contact@company-office.example</a>
    ${subject} 150 Forge Road 20260 Hamilton</p>`);
  const fields = verifyContactOriginals(dossier,[profile,contact],true);
  assert.deepEqual(fields.map(item=>item.field),["website","officeEmail"],JSON.stringify({profile,contact}));
  const before=applyFollowUp({...base,dossier},fields.map(item=>({...item,officialCompanyChannel:undefined,workbenchFill:true})));
  assert.deepEqual(customerSummaries([before.card])[0].contactFillOfficeEmails,[]);
  const after=applyFollowUp(before.card,fields.map(item=>({...item,workbenchFill:true})));
  assert.deepEqual(customerSummaries([after.card])[0].contactFillOfficeEmails,["contact@company-office.example"]);
  assert.deepEqual(after.changedFields,["企业邮箱"]);
  assert.equal(applyFollowUp(after.card,fields.map(item=>({...item,workbenchFill:true}))).applied.length,0);
  assert.deepEqual(verifyContactOriginals({...dossier,city:"Ottawa"},[profile,contact],true),[]);
  assert.deepEqual(verifyContactOriginals({...dossier,name:"Calibration Holdings"},[profile,contact],true),[]);
});

test("same-page staff records keep dedicated channels and reject neighboring organizations and switchboards",()=> {
  const page = parsePublicHtml(website+"/team", `
    <title>Calibration Industries leadership</title>
    <div><h3>Alba Test</h3><div>Procurement Director</div></div>
    <section><p><strong>Alexis Martin</strong><br>(Plant Manager)<br>
    <a href="mailto:alexis.martin@calibration-industries.example">alexis.martin@calibration-industries.example</a>
    <a href="tel:+16135550140">+1 613 555 0140</a><a href="tel:+16135550189">+1 613 555 0189</a>
    <a href="tel:+16135550155">+1 613 555 0199</a>
    </p></section>
    <section><p>Unrelated Foundry Ltd</p><p><strong>Robin Fraser</strong><br>(Plant Manager)<br>
    <a href="mailto:robin.fraser@calibration-industries.example">robin.fraser@calibration-industries.example</a></p></section>
    <footer>Switchboard +1 613 555 0189</footer>`);
  const fields=verifyStaffBlocks(base.dossier,[page]);
  assert.ok(fields.some(item=>item.name==="Alba Test" && item.field==="person"));
  assert.ok(fields.some(item=>item.name==="Alexis Martin" && item.field==="personEmail"));
  assert.ok(fields.some(item=>item.value==="+1 613 555 0140"),JSON.stringify({blocks:page.staffBlocks,fields}));
  assert.ok(!fields.some(item=>item.value==="+1 613 555 0189" || item.value==="+1 613 555 0199" || item.name==="Robin Fraser"));
});

test("an unset official website is established by its legal publisher and known location, not a domain guess",()=> {
  const d={...base.dossier,website:""};
  const sales=parsePublicHtml(website+"/sales", `<p><strong>Alexis Martin</strong><br>(Plant Manager)<br>
    <a href="mailto:alexis.martin@calibration-industries.example">alexis.martin@calibration-industries.example</a></p>
    <footer><a href="/impressum">Legal</a><a href="https://affiliate.example/impressum">Affiliate</a></footer>`);
  const url=website+"/impressum";
  const local="The provider and therefore responsible for the commercial and business website is ";
  const page=(publisher:string,address:string)=>({url,title:"Legal",text:local+publisher+" "+address,links:[]});
  assert.deepEqual(operatorNoticeLinks([sales]),[url]);
  assert.deepEqual(verifyStaffBlocks(d,[sales]),[]);
  for (const bad of [
    page(d.name+" & Co. KG","Registered office: Hamilton"),
    page(d.name,"Registered office: Toronto"),
    {...page(d.name,"Registered office: Hamilton"),url:website+"/catalogue"},
  ]) assert.deepEqual(verifyStaffBlocks(d,[sales,bad]),[]);
  const sources=[sales,page(d.name,"Registered office: 150 Forge Road, Hamilton, Canada")];
  assert.equal(verifiedSiteOperator(d,sources)?.sourceUrl,url);
  assert.deepEqual(verifyStaffBlocks(d,sources).map(item=>item.field),["person","personEmail"]);
});
const old = "Calibration Industries Ltd: former Plant Manager Robin Fraser, robin@calibration-industries.example.";
const neighbor = "Unrelated Foundry Ltd: Hamilton office, ray@unrelated.example.";
function finding(field: Finding["field"], value: string, quote: string, fields: Partial<Finding> = {}): Finding {
  return { field, value, quote, entityQuote: base.dossier.name, page: 1, name: "", role: "", ...fields };
}
const fixture = {
  pages: [{ url: website + "/contact", title: "", links: [], text: [person, office, address, profile, old, neighbor].join("\n") }],
  attempted: 2,
  findings: [
    finding("officePhone", "+1 613 555 0189", office),
    finding("personEmail", "alexis.martin@calibration-industries.example", person, {name:"Alexis Martin",role:"Plant Manager"}),
    finding("address", "150 Forge Road, Hamilton, Canada", address),
    finding("profile", profile, profile),
    finding("personPhone", "+1 613 555 0189", person + "\n" + office, {name:"Alexis Martin",role:"Plant Manager"}),
    finding("personEmail", "robin@calibration-industries.example", old, {name:"Robin Fraser",role:"Plant Manager"}),
    finding("officeEmail", "ray@unrelated.example", neighbor, {entityQuote:"Unrelated Foundry Ltd"}),
    finding("officeEmail", "invented@calibration-industries.example", office),
  ],
};

function withOffice<T extends { dossier: Dossier }>(card:T):T {
  return {...card,dossier:{...card.dossier,contacts:[...card.dossier.contacts,
    {kind:"general",name:card.dossier.name,role:"公司公邮",channel:"info@calibration-industries.example",
      sourceUrl:website+"/contact",status:"已核实"}]}};
}

test("only attributed original evidence reaches the same customer projection used by Excel", () => {
  const accepted = verifyFollowUp(base.dossier, fixture);
  assert.deepEqual(accepted.map(f => f.field), ["officePhone", "personEmail", "address", "profile"]);
  const result = applyFollowUp(base, accepted);
  const row = customerSummaries([result.card])[0];
  assert.deepEqual(row.officePhones, ["+1 613 555 0189"]);
  assert.deepEqual(row.contacts[0].emails, ["alexis.martin@calibration-industries.example"]);
  assert.deepEqual(row.contacts[0].phones, []);
  assert.equal(result.card.dossier.match, "pending");
  assert.equal(completeness(result.card).filled, 6);
  assert.equal(applyFollowUp(result.card, accepted).changedFields.length, 0);
});

test("duplicate requests and active requests are persisted to the same job and can never retry by replay", async () => {
  const db = await openDB(":memory:");
  try {
    await migrate(db);
    await db.query("INSERT INTO runs(id,request_key,input) VALUES($1,'fixture','{}')", [base.run_id]);
    const jobs = new CompanyFollowUp(db, async () => base);
    const one = randomUUID(), two = randomUUID();
    const first = await jobs.submit(base, one);
    const duplicate = await jobs.submit(base, one);
    const concurrent = await jobs.submit(base, two);
    assert.equal(first.job!.id, duplicate.job!.id);
    assert.equal(first.job!.id, concurrent.job!.id);
    await db.query("UPDATE company_followups SET status='running'");
    await jobs.recover();
    assert.equal((await jobs.status(base)).job!.status, "queued");
    await db.query("UPDATE company_followups SET status='failed'");
    assert.equal((await jobs.submit(base, two)).job!.id, first.job!.id);
    assert.notEqual((await jobs.submit(base, randomUUID())).job!.id, first.job!.id);
  } finally { await db.close(); }
});

test("array protocol maps distinct companies, permits null and preserves a verified name without a direct channel", async () => {
  const { parseCompanyArray } = await import("../src/company-follow-up-protocol");
  const blank = { company_id: "a", website: null, address: null, company_email: null,
    switchboard: null, company_profile: null, scale: null, rating: null, contacts: [] };
  const first = { ...blank, contacts: [{
    name: "Alexis Martin", title: "Plant Manager", source_id: 1, quote: person,
    entity_quote: base.dossier.name, work_email: null, work_phone: null,
  }] };
  const expected = new Map([["a", 1], ["b", 2]]);
  const second = { ...blank, company_id: "b", address: {value:"150 Forge Road, Hamilton, Canada",
    source_id:2, quote: address, entity_quote:base.dossier.name} };
  const parsed = parseCompanyArray(JSON.stringify([first, second]), expected);
  assert.deepEqual(parsed.map(({id, findings}) => [id, findings.map(f=>f.field)]),
    [["a", ["person"]], ["b", ["address"]]]);
  const namedOnly = applyFollowUp(base, verifyFollowUp(base.dossier, { ...fixture, findings: parsed[0].findings }));
  const result = customerSummaries([namedOnly.card])[0];
  assert.equal(result.contacts[0].name, "Alexis Martin");
  assert.deepEqual(result.contacts[0].emails, []);
  for (const invalid of [{items:[first, second]}, [first], [first, first], [first, {...second, company_id:"extra"}],
    [first, {...second, address:{...second.address,source_id:3}}]])
    assert.throws(() => parseCompanyArray(JSON.stringify(invalid), expected));
  assert.deepEqual(parseCompanyArray("[]", expected), []);
  assert.deepEqual(parseCompanyArray(JSON.stringify([blank]), new Map([["a", 0]]))[0].findings, []);
});

test("a grade needs same-company verified scale and existing business evidence and does not replace a stored grade", () => {
  const size = "Calibration Industries Ltd operates 6 concrete plants in Ontario, Canada.";
  const match = {...base, dossier:{...base.dossier, match:"matched" as const}};
  const verified = verifyFollowUp(match.dossier, {
    ...fixture, pages:[{...fixture.pages[0],text:size}],
    findings:[finding("scale",size,size)],
  });
  const graded = applyFollowUp(match, verified, "A");
  assert.equal(graded.card.dossier.enterpriseRating?.grade, "A");
  assert.equal(applyFollowUp(match, verified, "AA").card.dossier.enterpriseRating, undefined);
  assert.equal(applyFollowUp(match, [], "A").card.dossier.enterpriseRating, undefined);
  assert.equal(applyFollowUp(match, verified, null).card.dossier.enterpriseRating, undefined);
  assert.equal(applyFollowUp(match, graded.applied).card.dossier.enterpriseRating?.grade, "A");
  const previous = {...match, dossier:{...match.dossier, enterpriseRating:{grade:"B" as const,reason:"旧证据",sources:[website]}}};
  assert.equal(applyFollowUp(previous, verified, "A").card.dossier.enterpriseRating?.grade, "B");
});

test("contact-fill uses displayed unique gaps, reuses active work and persists coherent progress", async () => {
  const db=await openDB(":memory:");
  try {
    await migrate(db);
    await db.query("INSERT INTO runs(id,request_key,input,status) VALUES($1,'contact-fixture','{}','completed')",[base.run_id]);
    const complete = withOffice(applyFollowUp(base,verifyFollowUp(base.dossier,{...fixture,findings:[fixture.findings[1]]})).card);
    complete.dossier.discoveryResult={status:"pending",evidence:[],registrationKey:"different company ID"};
    const pending = withOffice({...base,id:"pending",dossier:{...base.dossier} as Dossier});
    const newSite = (id:string) => ({
      id,site:id,date:"",process:"grinding",capacity:"",sourceUrl:website,quote:"",status:"pending" as const,
    });
    const same = {...pending,id:"duplicate",dossier:{...pending.dossier,
      discoveryResult:{status:"pending" as const,evidence:[],registrationKey:"company ID", facilities:[newSite("station-alpha")]}}};
    pending.dossier={...same.dossier,discoveryResult:{...same.dossier.discoveryResult,facilities:[newSite("station-alpha")]}};
    const failure={...base,id:"failure",dossier:{...base.dossier,name:"Other company"}};
    const cards=[complete,pending,same,failure];
    const calls:string[]=[];
    const research:typeof import("../src/deepseek-follow-up").researchCompany=async (id,_d,missing,_signal,only)=>{
      calls.push(id);
      assert.equal(only,true);
      assert.ok(!missing.includes("地址"));
      if(id==="failure")throw new (await import("../src/deepseek-follow-up")).FollowUpError("DeepSeek 接口未授权（HTTP 403）");
      assert.ok(missing.includes("本人工作直联"));
      return { ...fixture, findings:[fixture.findings[1],fixture.findings[2]] };
    };
    const queue = new CompanyFollowUp(db,async id=>cards.find(card=>card.id===id),research,async()=>true);
    const zero=await queue.contactsInRun(base.run_id,cards);
    assert.deepEqual(zero.metrics,{companies:3,sites:1,named:1,direct:1});
    assert.equal(zero.eligible,2);
    assert.equal(zero.batch,null);
    assert.equal((await queue.contactSingle(complete,randomUUID(),cards)).job,null);
    const active=await queue.contactSingle(same,randomUUID(),cards);
    assert.equal(active.job?.status,"queued");
    const key=randomUUID(), second=randomUUID();
    const batch=await queue.contactsInRun(base.run_id,cards,key);
    assert.equal(batch.batch?.total,2);
    assert.equal(batch.batch?.queued,2);
    assert.equal((await queue.contactsInRun(base.run_id,cards,second)).batch?.id,batch.batch?.id);
    assert.equal((await queue.contactSingle(pending,randomUUID(),cards)).job?.id,active.job?.id);
    await queue.tick();
    await queue.tick();
    const resumed=new CompanyFollowUp(db,async id=>cards.find(card=>card.id===id),research,async()=>true);
    const result=await resumed.contactsInRun(base.run_id,cards);
    assert.equal(result.batch?.completed,1);
    assert.equal(result.batch?.updated,1);
    assert.equal(result.batch?.failed,1);
    assert.deepEqual(calls,["pending","failure"]);
    assert.equal(result.eligible,1);
    assert.equal(result.metrics.direct,2);
    const projected=await resumed.project(cards);
    assert.equal(projected[1].dossier.addresses.length,0);
    assert.equal((await resumed.contactsInRun(base.run_id,cards,second)).batch?.id,batch.batch?.id);
    assert.equal((await db.query("SELECT count(*)::int AS count FROM company_followups")).rows[0].count,2);
  } finally { await db.close(); }
});

test("the batch only counts findings added after it adopted a single-company job", async () => {
  const db = await openDB(":memory:");
  try {
    await migrate(db);
    await db.query("INSERT INTO runs(id,request_key,input,status) VALUES($1,'batch-adoption','{}','completed')",[base.run_id]);
    const queue = new CompanyFollowUp(db,async()=>base,async()=>fixture,async()=>true);
    const single = await queue.contactSingle(base,randomUUID(),[base]);
    assert.ok(single.job);
    const [phone, personEmail] = verifyFollowUp(base.dossier,fixture);
    await db.query("UPDATE company_followups SET status='running',accepted=$2,changed_fields=$3,contact_progress=$4 WHERE id=$1",
      [single.job.id,JSON.stringify([phone]),JSON.stringify(["公开转接线索"]),
        JSON.stringify({startedAt:Date.now(),rounds:[],missing:[]})]);
    const requestId = randomUUID();
    assert.equal((await queue.contactsInRun(base.run_id,[base],requestId)).batch?.running,1);
    await db.query("UPDATE company_followups SET status='incomplete' WHERE id=$1",[single.job.id]);
    const existing = (await queue.contactsInRun(base.run_id,[base],requestId)).batch;
    assert.equal(existing?.updated,0);
    assert.equal(existing?.partial,0);
    await db.query("UPDATE company_followups SET accepted=$2 WHERE id=$1",[single.job.id,JSON.stringify([phone,personEmail])]);
    const enriched = (await queue.contactsInRun(base.run_id,[base],requestId)).batch;
    assert.equal(enriched?.updated,1);
    assert.equal(enriched?.partial,1);
  } finally { await db.close(); }
});

test("key-role-explore executes its validator and separates a work channel, routing and a name-only lead", async () => {
  const { loadKeyRoleSkill, validateKeyRoleReceipt } = await import("../src/key-role-follow-up");
  const signal = AbortSignal.timeout(8000);
  const skill = await loadKeyRoleSkill(signal);
  assert.match(skill.upstreamSha256, /^[a-f0-9]{64}$/u);
  const pages = fixture.pages;
  const citation = (quote:string) => ({ source_id:1, entity_quote:base.dossier.name, quote });
  const named = { rank:1, name:"Alexis Martin", title_raw:"Plant Manager", source_url:pages[0].url, ...citation(person) };
  const report = { company_id:base.id, input_index:0, company_name:base.dossier.name,
    contacts:[{ ...named, phone:null, email:{value:"alexis.martin@calibration-industries.example", ...citation(person)},
      contact_method_kind:"direct", routing_instruction:null }], named_leads:[], gaps:[], sources:[pages[0].url] };
  const expected = [{ id:base.id, name:base.dossier.name, pages }];
  const [entry] = await validateKeyRoleReceipt(JSON.stringify([report]), expected, signal);
  assert.deepEqual(entry.findings.map(item => item.field), ["person","personEmail"]);
  const routing = {...report, contacts:[{ ...named, email:null, phone:{value:"+16135550189", ...citation(office)},
    contact_method_kind:"routing", routing_instruction:"Call the office for the plant manager" }] };
  const [route] = await validateKeyRoleReceipt(JSON.stringify([routing]), expected, signal);
  assert.deepEqual(route.findings.map(item => item.field), ["person","officePhone"]);
  assert.equal(customerSummaries([applyFollowUp(base,verifyFollowUp(base.dossier,{...fixture,findings:route.findings})).card])[0].contacts[0].phones.length,0);
  const [noChannel] = await validateKeyRoleReceipt(JSON.stringify([{...report, contacts:[], named_leads:[named], gaps:["No business channel"]}]),expected,signal);
  assert.deepEqual(noChannel.findings.map(item => item.field),["person"]);
  assert.equal(noChannel.gapCount,1);
  const [badChannel] = await validateKeyRoleReceipt(JSON.stringify([{...report,
    contacts:[{...report.contacts[0],source_url:pages[0].url+"#team",
      email:{...report.contacts[0].email,source_id:9}}]}]),expected,signal);
  assert.deepEqual(badChannel.findings.map(item=>item.field),["person"]);
  assert.equal(badChannel.dropped,1);
  const [badPerson] = await validateKeyRoleReceipt(JSON.stringify([{...report,
    website:{value:website,...citation(base.dossier.name)}, contacts:[{...report.contacts[0],source_url:"https://foreign.example/"}]}]),expected,signal);
  assert.deepEqual(badPerson.findings.map(item=>item.field),["website"]);
  const invalid = [
    [{...report,company_id:"different"}],
    [{...report,company_name:"Other affiliate"}],
    [{...report,sources:["https://foreign.example/"]}],
    [{...report,sources:[]}], [],
    [{...routing,contacts:[{...routing.contacts[0],routing_instruction:null}]}],
    [{...report,contacts:[{...report.contacts[0],email:{...report.contacts[0].email,value:"a***i@example.test"}}]}],
  ];
  for (const data of invalid) await assert.rejects(validateKeyRoleReceipt(JSON.stringify(data),expected,signal));
});

test("worker rechecks current contact-fill eligibility of the entire legal group before the provider runs", async () => {
  const db = await openDB(":memory:");
  try {
    await migrate(db);
    await db.query("INSERT INTO runs(id,request_key,input,status) VALUES($1,'late-fill-fixture','{}','completed')",[base.run_id]);
    const canonical = structuredClone(base);
    const alias = {...structuredClone(base), id:"alias"};
    const cards: import("../src/company-follow-up").FollowUpCard[] = [canonical, alias];
    let calls = 0;
    const queue = new CompanyFollowUp(db,async id=>cards.find(c=>c.id===id),async()=>{
      calls++;
      throw Error("completed contacts should never reach the provider");
    },async()=>true,async()=>cards);
    const submitted = await queue.contactSingle(canonical,randomUUID(),cards);
    assert.equal(submitted.job?.status,"queued");
    cards[1] = withOffice(applyFollowUp(alias,verifyFollowUp(alias.dossier,{...fixture,findings:[fixture.findings[1]]})).card);
    await queue.tick();
    assert.equal(calls,0);
    assert.equal((await queue.status(canonical)).job?.status,"completed");
    assert.equal((await db.query<{audit:{accepted:number}}>("SELECT audit FROM company_followups")).rows[0].audit.accepted,0);
    assert.equal((await queue.contactsInRun(base.run_id,cards,randomUUID())).eligible,0);
  } finally {await db.close();}
});

test("card and queue eligibility require a usable channel held by one named current person", async () => {
  const { customerHasDirectContact } = await import("../src/customer-summary");
  const individual = {name:"Alexis Martin",role:"Plant Manager",emails:[],phones:[]};
  const contacts = [individual, {name:"Other Contact",role:"Plant Manager",emails:["procurement@example.test","a***i@example.test"],phones:["1111111111111111"]}];
  assert.equal(customerHasDirectContact({contacts}),false);
  assert.equal(customerHasDirectContact({contacts:[{...individual,phones:["+1 202 555 0194"]}]}),true);
  assert.equal(customerHasDirectContact({contacts:[{...individual,emails:["alexis.martin@example.test"]}]}),true);
});

test("three-gap policy recognises attributable saved values, rejects directory, parent mailbox and mismatched person", async () => {
  const {customerContactFill}=await import("../src/customer-summary");
  const fill=(card: import("../src/company-follow-up").FollowUpCard)=>customerContactFill(customerSummaries([card])[0]).missing;
  const full=withOffice(applyFollowUp(base,verifyFollowUp(base.dossier,{...fixture,findings:[fixture.findings[1]]})).card);
  assert.deepEqual(fill(full),[]);
  assert.deepEqual(fill({...full,dossier:{...full.dossier,contacts:full.dossier.contacts.filter(c=>c.kind==="person")}}),["officeEmail"]);
  const directory = {...full,dossier:{...full.dossier,website:"https://www.kompass.com/companies/example",
    contacts:full.dossier.contacts.filter(c=>c.kind==="person")}};
  assert.deepEqual(fill(directory),["website","officeEmail"]);
  const parent = {...full,dossier:{...full.dossier,contacts:full.dossier.contacts.map(c=>c.kind==="person"?c:
    {...c,channel:"info@parent.example",sourceUrl:"https://parent.example",role:"集团共享"})}};
  assert.deepEqual(fill(parent),["officeEmail"]);
  const sharedWebsite = {...full,dossier:{...full.dossier,
    websiteEvidence:{sourceUrl:website,quote:"Calibration Industries is the parent company; group shared website only."}}};
  assert.deepEqual(fill(sharedWebsite),["website","officeEmail"]);
  const sameHostLegal = {...full,dossier:{...full.dossier,
    websiteEvidence:{sourceUrl:website,quote:"Calibration Industries Ltd, registered office and official website."}}};
  assert.deepEqual(fill(sameHostLegal),[]);
  const namedBranch = {...full,dossier:{...full.dossier,name:"Calibration Industries Canada Ltd"}};
  assert.deepEqual(fill(namedBranch),["website","officeEmail"]);

  const other = structuredClone(full);
  other.dossier.keyContacts!.people[0].channels[0].name="Different Employee";
  assert.deepEqual(fill(other),["keyContact"]);
});

test("a paid round saves an official website before the next distinct route, resumes without replay, and completes on real coverage", async () => {
  const db=await openDB(":memory:");
  try {
    await migrate(db);
    await db.query("INSERT INTO runs(id,request_key,input,status) VALUES($1,'three-stage-fixture','{}','completed')",[base.run_id]);
    const card={...base,dossier:{...base.dossier,website:""}};
    const witness="Calibration Industries Ltd, Hamilton, Canada — official company website.";
    const mailbox="Calibration Industries Ltd, Hamilton, Canada — Company e-mail info@calibration-industries.example";
    const sitePage={url:website+"/",title:base.dossier.name,links:[],text:witness};
    const newPage={url:website+"/staff",title:base.dossier.name,links:[],text:[person,mailbox].join("\n")};
    const transport = {protocol:"company-array-v1" as const,topLevel:"array" as const,companyResults:1, skill:"key-role-explore" as const,
      responseSha256:"fixture",templateSha256:"fixture"};
    const calls:string[]=[];
    let queue:CompanyFollowUp;
    let interrupted=false;
    const provider:typeof import("../src/deepseek-follow-up").researchCompany=async (_id,d,_missing,_signal,only,round)=>{
      assert.ok(only && round);
      calls.push(round.id);
      if (calls.length===1) {
        assert.equal(d.website,"");
        await round.observe({attempted:[sitePage.url],read:[sitePage.url],searches:1,models:1});
        return {pages:[sitePage],findings:[finding("website",website+"/",witness)],attempted:1,transport};
      }
      assert.equal((await queue.status(card)).contactFill.missing.includes("website"),false);
      assert.equal(round.fields.includes("website"),false);
      assert.ok(round.priorUrls.includes(sitePage.url));
      if (!interrupted) {
        interrupted=true;
        await round.observe({attempted:[website+"/interrupted"],read:[],searches:1,models:0});
        queue.stop();
        return {pages:[],findings:[],attempted:1};
      }
      assert.ok(round.priorUrls.includes(website+"/interrupted"));
      await round.observe({attempted:[newPage.url],read:[newPage.url],searches:1,models:1});
      return {pages:[newPage],findings:[fixture.findings[1],finding("officeEmail","info@calibration-industries.example",mailbox)],
        attempted:1,transport};
    };
    queue=new CompanyFollowUp(db,async()=>card,provider,async()=>true);
    const req=randomUUID();
    await queue.contactSingle(card,req,[card]);
    await queue.tick();
    assert.equal((await queue.status(card)).job?.status,"running");
    assert.deepEqual((await queue.status(card)).contactFill.missing,["officeEmail","keyContact"]);
    queue=new CompanyFollowUp(db,async()=>card,provider,async()=>true);
    await queue.recover();
    await queue.tick();
    const final=await queue.status(card);
    assert.equal(final.job?.status,"completed");
    assert.equal(final.job?.rounds,3);
    assert.deepEqual(final.contactFill.missing,[]);
    assert.deepEqual(calls,["website:0","officeEmail:0","keyContact:0"]);
    assert.equal((await queue.contactSingle(card,req,[card])).job?.id,final.job?.id);
    const [row]=customerSummaries(await queue.project([card]));
    assert.equal(row.contactFillWebsite,website+"/");
    assert.deepEqual(row.contactFillOfficeEmails,["info@calibration-industries.example"]);
    assert.deepEqual(row.contacts[0].emails,["alexis.martin@calibration-industries.example"]);
  } finally {await db.close();}
});

test("empty slices automatically exhaust independent routes with one batch and one job", async () => {
  const db=await openDB(":memory:");
  try {
    await migrate(db);
    await db.query("INSERT INTO runs(id,request_key,input,status) VALUES($1,'unresolved-fixture','{}','completed')",[base.run_id]);
    const routes:string[]=[];
    const queue=new CompanyFollowUp(db,async()=>base,async (_id,_d,_m,_s,_only,round)=>{
      routes.push(round!.id);
      return {pages:[],findings:[],attempted:0};
    },async()=>true);
    const first=randomUUID();
    const initial=await queue.contactsInRun(base.run_id,[base],first);
    await queue.tick();
    let state=await queue.status(base);
    assert.equal(state.job?.status,"queued");
    assert.equal(state.job?.autoContinuing,true);
    assert.equal(state.job?.rounds,3);
    assert.equal((await queue.contactsInRun(base.run_id,[base],randomUUID())).batch?.id,initial.batch?.id);
    const job=state.job?.id;
    for (let i=0;i<3;i++) await queue.tick();
    state=await queue.status(base);
    assert.equal(state.job?.id,job);
    assert.equal(state.job?.status,"incomplete");
    assert.match(state.job?.error ?? "",/可用检索路线已查过/u);
    assert.deepEqual(state.contactFill.missing,["officeEmail","keyContact"]);
    assert.equal((await queue.contactsInRun(base.run_id,[base],first)).batch?.incomplete,1);
    assert.equal((await queue.contactsInRun(base.run_id,[base],first)).batch?.filled,0);
    assert.equal(new Set(routes).size,12);
    assert.equal(routes.length,12);
    assert.equal((await db.query("SELECT id FROM company_followups")).rows.length,1);
  } finally {await db.close();}
});

test("the contact job persists landed staff evidence despite a rejected model citation", async () => {
  const db = await openDB(":memory:");
  try {
    await migrate(db);
    await db.query("INSERT INTO runs(id,request_key,input,status) VALUES($1,'staff-block-fixture','{}','completed')",[base.run_id]);
    const card = withOffice(base);
    const page = parsePublicHtml(website+"/team", `<title>Calibration Industries</title>
    <p><strong>Alexis Martin</strong><br>(Plant Manager)<br>
    <a href="mailto:alexis.martin@calibration-industries.example">alexis.martin@calibration-industries.example</a></p>`);
    let calls = 0;
    const queue = new CompanyFollowUp(db,async()=>card,async(_id,_d,_m,_s,_only,round)=>{
      calls++;
      await round!.observe({attempted:[page.url],read:[page.url],searches:1,models:1},[page]);
      const {FollowUpError} = await import("../src/deepseek-follow-up");
      throw new FollowUpError("key-role-explore [source-binding] 联系人职位的链接与原文不一致");
    },async()=>true);
    await queue.contactsInRun(base.run_id,[card],randomUUID());
    await queue.tick();
    assert.equal(calls,1);
    const state = await queue.status(card);
    assert.equal(state.job?.status,"completed");
    const [projected] = customerSummaries(await queue.project([card]));
    assert.equal(projected.contacts[0].name,"Alexis Martin");
    assert.equal(projected.contacts[0].emails.length,1);
  } finally { await db.close(); }
});

test("the contact job persists landed staff evidence despite an executor timeout", async () => {
  const db = await openDB(":memory:");
  try {
    await migrate(db);
    await db.query("INSERT INTO runs(id,request_key,input,status) VALUES($1,'staff-timeout-fixture','{}','completed')",[base.run_id]);
    const card = withOffice(base);
    const page = parsePublicHtml(website+"/team", `<title>Calibration Industries</title>
    <p><strong>Alexis Martin</strong><br>(Plant Manager)<br>
    <a href="mailto:alexis.martin@calibration-industries.example">alexis.martin@calibration-industries.example</a></p>`);
    let calls = 0;
    const queue = new CompanyFollowUp(db,async()=>card,async(_id,_d,_m,_s,_only,round)=>{
      calls++;
      await round!.observe({attempted:[page.url],read:[page.url],searches:1,models:1},[page]);
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    },async()=>true);
    await queue.contactsInRun(base.run_id,[card],randomUUID());
    await queue.tick();
    assert.equal(calls,1);
    const state = await queue.status(card);
    assert.equal(state.job?.status,"completed");
    const [projected] = customerSummaries(await queue.project([card]));
    assert.equal(projected.contacts[0].name,"Alexis Martin");
    assert.equal(projected.contacts[0].emails.length,1);
  } finally { await db.close(); }
});

test("fourth route completes the same job, restarts retain prior sources, and waiting out the slice does not bill", async () => {
  const db=await openDB(":memory:");
  try {
    await migrate(db);
    await db.query("INSERT INTO runs(id,request_key,input,status) VALUES($1,'fourth-fixture','{}','completed')",[base.run_id]);
    const card=withOffice(base);
    const calls:string[]=[];
    const checked:typeof import("../src/deepseek-follow-up").researchCompany=async(_id,_d,_m,_s,_only,round)=>{
      assert.ok(round);
      calls.push(round.id);
      const url=website+"/"+round.id.replace(":","-");
      await round.observe({attempted:[url],read:[],searches:1,models:0});
      if(calls.length<4)return {pages:[],findings:[],attempted:1};
      assert.equal(round.priorUrls.length,3);
      return {...fixture,findings:[fixture.findings[1]]};
    };
    const first=new CompanyFollowUp(db,async()=>card,checked,async()=>true);
    const req=randomUUID();
    const result=await first.contactSingle(card,req,[card]);
    await first.tick();
    assert.equal((await first.status(card)).job?.status,"queued");
    assert.equal((await first.status(card)).job?.autoContinuing,true);
    const resumed=new CompanyFollowUp(db,async()=>card,checked,async()=>true);
    await resumed.recover();
    await resumed.tick();
    const final=await resumed.status(card);
    assert.equal(final.job?.id,result.job?.id);
    assert.equal(final.job?.status,"completed");
    assert.equal(final.job?.rounds,4);
    assert.deepEqual(calls,["keyContact:0","keyContact:1","keyContact:2","keyContact:3"]);
  } finally {await db.close();}
});

test("total active budget terminates truthfully and repeated transient failures attempt only new routes", async () => {
  const db=await openDB(":memory:");
  try {
    await migrate(db);
    await db.query("INSERT INTO runs(id,request_key,input,status) VALUES($1,'budget-fixture','{}','completed')",[base.run_id]);
    const { FollowUpError } = await import("../src/deepseek-follow-up");
    const seen:string[]=[];
    const queue=new CompanyFollowUp(db,async()=>base,async(_id,_d,_m,_s,_only,round)=>{
      seen.push(round!.id);
      throw new FollowUpError("DeepSeek 接口连接失败、超时或返回不可用");
    },async()=>true);
    const one=await queue.contactSingle(base,randomUUID(),[base]);
    await db.query("UPDATE company_followups SET contact_progress=$1 WHERE id=$2",[
      JSON.stringify({startedAt:Date.now()-5_000_000,spentMs:870_000,rounds:[],missing:["officeEmail","keyContact"]}),one.job?.id]);
    await queue.tick();
    assert.match((await queue.status(base)).job?.error ?? "",/累计执行预算.*尚未查完/u);
    assert.equal(seen.length,0);
    await queue.contactSingle(base,randomUUID(),[base]);
    await queue.tick();
    const result=await queue.status(base);
    assert.equal(result.job?.status,"failed");
    assert.match(result.job?.error ?? "",/连续两条独立路线.*尚未查完/u);
    assert.deepEqual(seen,["officeEmail:0","keyContact:0"]);
  } finally {await db.close();}
});

test("an explicit official legal owner plus a visible mailbox href survives an unusable model receipt", async () => {
  const { readDeclaredCompanyMailbox, validateKeyRoleReceipt } = await import("../src/key-role-follow-up");
  const signal=AbortSignal.timeout(6000);
  const goodPage={url:website+"/legal",title:base.dossier.name,
    text:"Email info@calibration-industries.example Contact. The provider and therefore responsible for the commercial website is Calibration Industries Ltd.",
    links:["mailto:info@calibration-industries.example?subject=Inquiry"]};
  const foreign={...goodPage,url:"https://parent.example/legal"};
  const shared={...goodPage,text:goodPage.text.replace("Contact.","Group shared Contact.")};
  const adjacent={...goodPage,text:goodPage.text.replace(base.dossier.name,base.dossier.name+"ful")};
  const wrongEntity={...goodPage,text:goodPage.text.replace(base.dossier.name,"Other Companies Ltd")};
  const obscured={...goodPage,text:goodPage.text.replace("info@","i***@")};
  const priorDossier=structuredClone(base.dossier);
  const good=await readDeclaredCompanyMailbox(base.id,priorDossier,[goodPage],signal);
  assert.equal(good[0].value,"info@calibration-industries.example");
  for (const bad of [foreign,shared,adjacent,wrongEntity,obscured]) {
    assert.deepEqual(await readDeclaredCompanyMailbox(base.id,priorDossier,[bad],signal),[]);
  }
  const expected=[{id:base.id,name:base.dossier.name,pages:[goodPage]}];
  await assert.rejects(validateKeyRoleReceipt("{broken",expected,signal),/response-json/u);
  await assert.rejects(validateKeyRoleReceipt(JSON.stringify([{company_id:base.id}]),expected,signal),/response-schema/u);
  const array = JSON.stringify([{company_id:base.id,input_index:0,company_name:base.dossier.name,
    website:null,company_email:null,contacts:[],named_leads:[],gaps:[],sources:[]}]);
  const fenced = "```json\r\n" + array + "\r\n```";
  assert.deepEqual(await validateKeyRoleReceipt(fenced,expected,signal), await validateKeyRoleReceipt(array,expected,signal));
  await assert.rejects(validateKeyRoleReceipt("Details\n"+fenced,expected,signal),/response-json/u);
  await assert.rejects(validateKeyRoleReceipt(fenced.replace(base.id,"wrong-id"),expected,signal),/company-binding/u);
  const reviewed=verifyFollowUp(priorDossier,{findings:good,pages:[goodPage],attempted:1,
    transport:{skill:"key-role-explore",protocol:"company-array-v1",topLevel:"array",companyResults:1,responseSha256:"fixture",templateSha256:"fixture"}});
  const updated=applyFollowUp(base,reviewed.map(v=>({...v,workbenchFill:true}))).card;
  assert.equal(customerSummaries([updated])[0].contactFillOfficeEmails[0],"info@calibration-industries.example");
});

test("a local incorporation notice retains a current co-manager without treating a former co-manager as current", () => {
  const role = "Co-gérante";
  const name = "Aline Exemple";
  const other = "Marc Exemple";
  const valid = "Calibration Industries Ltd, siège à Hamilton : Aline Exemple, Co-gérante en fonction.";
  const former = "Calibration Industries Ltd, siège à Hamilton : Marc Exemple, ancienne Co-gérante, a quitté ses fonctions.";
  const results = verifyFollowUp(base.dossier, {
    pages: [{url:"https://registry.example/notice/8",title:"Legal notice",text:valid+"\n"+former,links:[]}],
    findings: [finding("person",name,valid,{name,role}),finding("person",other,former,{name:other,role})], attempted:1,
  });
  assert.deepEqual(results.map(item=>[item.field,item.name]), [["person", name]]);
});

test("filing mandates are dated per subsidiary and never occupy the current contact slots", async () => {
  const {appointmentPages,disclosedAppointmentRows,reportAppointmentPeriod,reportedAppointment,governanceReportLinks} = await import("../src/governance-evidence");
  const {verifiedReportAppointments} = await import("../src/company-follow-up");
  const url = "https://filings.example/annual-report-2025.pdf";
  const text = "Annual financial report 2025\nListe des mandats des administrateurs M. Jules Exemple Mandat occupé dans d’autres Conseils d’administration ou Conseils de surveillance • Calibration Industries Ltd : Président du Conseil d’administration • Neighbor Ltd : Président Directeur Général • Alliance Ltd : Administrateur M. Elise Exemple • Independent Ltd : Administratrice • Other Ltd : Administratrice";
  const pages = appointmentPages({url:url+"#2#2#2",title:"Report",text,links:[]},base.dossier.name);
  assert.equal(pages[0].url,url+"#page=2");
  const row = disclosedAppointmentRows(pages[0],base.dossier.name)[0];
  assert.deepEqual([row.name,row.role,row.year],["Jules Exemple","Président du Conseil d’administration","2025"]);
  assert.equal(reportAppointmentPeriod(pages[0],base.dossier.name,row.quote,"Elise Exemple",row.role),"");
  assert.deepEqual(disclosedAppointmentRows(pages[0],"Calibration Industries"),[]);
  const values=verifiedReportAppointments(base.dossier,pages);
  const a=applyFollowUp(base,values);
  assert.deepEqual(a.changedFields,[reportedAppointment]);
  assert.equal(a.card.dossier.disclosures?.[0].date,"2025");
  assert.equal(customerSummaries([a.card])[0].contacts.length,0);
  assert.equal(applyFollowUp(a.card,values).applied.length,0);
  const {customerWorkbook}=await import("../src/customer-workbook");
  const {default:ExcelJS}=await import("exceljs");
  const excel=new ExcelJS.Workbook();
  await excel.xlsx.load(await customerWorkbook([a.card],true) as unknown as ArrayBuffer);
  assert.match(String(excel.worksheets[0].getCell("O2").value),/2025 年报告 · Jules Exemple/);
  assert.equal(excel.worksheets[0].getCell("G2").value,"未核实");
  assert.deepEqual(governanceReportLinks([{url:"https://filings.example/investor-relations",title:"Investor relations",text:"Annual reports",links:["/annual-report-2024.pdf","/annual-report-2025.pdf","https://unrelated.example/annual-report-2026.pdf"]}]),[url,"https://filings.example/annual-report-2024.pdf"]);
});

test("Codex contact array binds company identity and refuses adjacent same-name business", async () => {
  const {parseCodexContactReceipt,codexContactFindings,researchContactsWithCodex}=await import("../src/codex-contact-follow-up");
  const homepage=website+"/contact";
  const name="Alexis Martin";
  const title="Plant Manager";
  const quote="Calibration Industries Ltd, Hamilton, Canada: Alexis Martin, Plant Manager.";
  const value={company_id:base.id,company_name:base.dossier.name,website:null,company_email:null,switchboard:null,address:null,
    field_evidence:{website:[],company_email:[],switchboard:[],address:[]},
    contacts:[{name,title,role_status:"needs_review",direct_email:null,direct_phone:null,routing:null,
      role_evidence:[{url:homepage,quote,published_at:null}],channel_evidence:[]}],visited_urls:[homepage],gaps:[]};
  const raw=JSON.stringify([value]);
  assert.throws(()=>parseCodexContactReceipt(raw,"other-id",base.dossier.name),/主体编号/);
  assert.throws(()=>parseCodexContactReceipt(JSON.stringify(value),base.id,base.dossier.name),/数组/);
  const parsed=parseCodexContactReceipt(raw,base.id,base.dossier.name);
  assert.deepEqual(codexContactFindings(parsed,{...base.dossier,website:"",city:"Dakhla"},[{url:homepage,title:base.dossier.name,text:quote,links:[]}]),[]);
  const found=codexContactFindings(parsed,base.dossier,[{url:homepage,title:base.dossier.name,text:quote,links:[]}]);
  assert.deepEqual(found.map(v=>[v.field,v.roleStatus]),[["person","needs_review"]]);
  const result=verifyFollowUp(base.dossier,{findings:found,pages:[{url:homepage,title:base.dossier.name,text:quote,links:[]}],attempted:1});
  assert.equal(applyFollowUp(base,result).card.dossier.disclosures?.[0].name,name);
  assert.equal(customerSummaries([applyFollowUp(base,result).card])[0].contacts.length,0);
  const selfReported="https://viadeo.journaldunet.com/p/alexis-martin";
  const personProfile={...value.contacts[0],role_status:"current",direct_email:"alexis.martin@calibration-industries.example",
    role_evidence:[{url:selfReported,quote,published_at:null}]};
  const personal= parseCodexContactReceipt(JSON.stringify([{...value,contacts:[personProfile]}]),base.id,base.dossier.name);
  const rejected={};
  const personalFindings=codexContactFindings(personal,base.dossier,[{url:selfReported,title:name,text:quote,links:[]}],rejected);
  assert.deepEqual(personalFindings.map(v=>[v.field,v.roleStatus]),[["person","needs_review"]]);
  assert.deepEqual(rejected,{personEmail:{"original-unread":1}});
  await assert.rejects(researchContactsWithCodex(base.id,base.dossier,[],AbortSignal.abort()),/abort/i);
});

test("Codex reuses the same official origin and exact headquarters before recovering website and switchboard", async () => {
  const {verifiedCodexHeadOffice}=await import("../src/company-follow-up");
  const footerText="About us Calibration Industries is a Canadian valve manufacturer.";
  const pages=[
    {url:website+"/about",title:"Calibration Industries",text:footerText,footerText,links:[]},
    {url:website+"/sites",title:"Calibration Industries sites",text:"Head office in Hamilton Address: 120 Industrial Road. Phone: +1 613 555 0189 Our factories",footerText,links:[]},
  ];
  assert.deepEqual(verifiedCodexHeadOffice(base.dossier,pages).map(item=>item.field),["website","officePhone"]);
  assert.deepEqual(verifiedCodexHeadOffice({...base.dossier,city:"Toronto"},pages),[]);
  assert.deepEqual(verifiedCodexHeadOffice(base.dossier,[pages[1]]),[]);
});

test("concurrent ticks claim five distinct contacts and refill only the released slot", async () => {
  const db = await openDB(":memory:");
  const releases = new Map<string, () => void>();
  const calls: string[] = [];
  const ticks: Promise<void>[] = [];
  const until = async (condition: () => boolean) => {
    for (let attempt = 0; attempt < 100 && !condition(); attempt++) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.ok(condition());
  };
  try {
    await migrate(db);
    await db.query("INSERT INTO runs(id,request_key,input,status) VALUES($1,'parallel-contacts','{}','completed')", [base.run_id]);
    const cards = Array.from({ length: 6 }, (_, index) => ({
      ...structuredClone(base), id: "parallel-" + index,
      dossier: { ...structuredClone(base.dossier), name: "Independent Entity " + index, website: "",
        discoveryResult: { status: "pending" as const, evidence: [], registrationKey: "registration-" + index } },
    }));
    const queue = new CompanyFollowUp(db, async id => cards.find(card => card.id === id), async id => {
      if (!calls.includes(id)) {
        calls.push(id);
        await new Promise<void>(resolve => releases.set(id, resolve));
      }
      throw new (await import("../src/deepseek-follow-up")).FollowUpError("公开来源不可用（HTTP 403）");
    }, async () => true, async () => cards);
    assert.equal((await queue.contactsInRun(base.run_id, cards, randomUUID())).batch?.total, 6);
    ticks.push(queue.tick(), queue.tick());
    await until(() => releases.size === 5);
    const first = await queue.contactsInRun(base.run_id, cards);
    assert.equal(first.batch?.running, 5);
    assert.equal(first.batch?.queued, 1);
    releases.values().next().value?.();
    for (let attempt = 0; attempt < 100 && calls.length < 6; attempt++) {
      ticks.push(queue.tick());
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(new Set(calls).size, 6);
    const next = await queue.contactsInRun(base.run_id, cards);
    assert.equal(next.batch?.running, 5);
    assert.equal(next.batch?.queued, 0);
  } finally {
    for (const release of releases.values()) release();
    await Promise.allSettled(ticks);
    await db.close();
  }
});

test("contact navigation resolves relative same-site links and keeps roster and identity pages within the budget", async () => {
  const {codexContactReferenceUrls}=await import("../src/codex-contact-follow-up");
  const page={url:"https://www.company.test/fr",title:"Company",text:"Public information",
    links:["/contact-one","/contact-two","/contact-three","/contact-four","/fr/comite-de-direction",
      "./fiche-technique","//another.test/comite-de-direction","mailto:office@company.test","/fr/contact-known"]};
  const refs=codexContactReferenceUrls([page],"https://company.test/",["https://www.company.test/fr/contact-known"]);
  assert.deepEqual(refs,["https://www.company.test/fr/comite-de-direction","https://www.company.test/fiche-technique",
    "https://www.company.test/contact-one","https://www.company.test/contact-two"]);
  assert.deepEqual(codexContactReferenceUrls([page],"https://another.test/",[]),[]);
});

test("known contact sources are bounded and reject a cross-company redirect", async () => {
  const {collectKnownContactOriginals}=await import("../src/codex-contact-follow-up");
  const attempted:string[]=[];
  const home=website+"/";
  const good=website+"/team";
  const redirected=website+"/contact";
  const ignored=website+"/unrelated";
  const pages=await collectKnownContactOriginals(home,new AbortController().signal,async url=>{
    attempted.push(url);
    return {url:url===redirected ? "https://unrelated.example/" : url,title:"Fixture",text:"fixture",
      links:url===home ? [good,redirected,ignored,"https://unrelated.example/contact"] : []};
  });
  assert.ok(attempted.includes(redirected));
  assert.ok(!attempted.includes(ignored));
  assert.deepEqual(pages.map(page=>page.url),[home,good]);
  const legal = website+"/informations-legales";
  const management = website+"/management";
  const profile = website+"/fiche-technique";
  const bounded=await collectKnownContactOriginals(home,new AbortController().signal,async url=>({
    url,title:"Fixture",text:"fixture",links:url===home ? [good,management,legal,profile,redirected] : [],
  }));
  assert.deepEqual(bounded.map(page=>page.url),[home,redirected,good,management]);
});
