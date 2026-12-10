import { operatingCompanyDiscoveryAgentSchema } from "../src/domain";
let sent = false;
async function fixture(_prompt: string, schema: unknown) {
  if (schema !== operatingCompanyDiscoveryAgentSchema) throw Error("unexpected research branch");
  const cases = [
    ["Aurora Cimento Ltda", "Norte", "11.111.111/0001-11", "O operador Aurora Cimento Ltda CNPJ 11.111.111/0001-11 opera a moagem Norte."],
    ["Aurora Cimento Ltda", "Sul", "11.111.111/0002-11", "O operador Aurora Cimento Ltda CNPJ 11.111.111/0002-11 opera a fábrica Sul."],
    ["Boreal Cimento Ltda", "Leste", "22.222.222/0001-22", "Boreal Cimento Ltda, CNPJ 22.222.222/0001-22, opera a fábrica Leste; mesmo grupo Aurora."],
    ["Ceres Cimento Ltda", "Oeste", "33.333.333/0001-33", "Ceres Cimento Ltda CNPJ 33.333.333/0001-33: fábrica desativada permanentemente."],
    ["Duna Cimento Ltda", "Centro", "44.444.444/0001-44", "Duna Cimento Ltda CNPJ 44.444.444/0001-44: projeto em construção, sem produção."],
    ["Estrela Comércio Ltda", "Porto", "55.555.555/0001-55", "Estrela Comércio Ltda CNPJ 55.555.555/0001-55 é distribuidor, não produz cimento."],
    ["Foz Serviços Ltda", "Porto", "66.666.666/0001-66", "Foz Serviços Ltda CNPJ 66.666.666/0001-66 presta segurança. Gama Cimento Ltda opera a fábrica vizinha."],
  ];
  const candidates = sent ? [] : cases.map(([name, location, registrationId, quote],i) => ({
    name,location,website:"",reason:quote,lead:null,discoveryRecord:{legalName:name,registrationId,registry:"CNPJ", relationships: [], evidence:[{
      sourceUrl:"https://industry-fixture.example/record-"+i, quote, basis:"original", supports:"both"
    }]}}));
  sent = true;
  return operatingCompanyDiscoveryAgentSchema.parse({candidates,queries:["fixture"],coverage:"isolated",nextSteps:[],sourceReports:[]});
}


import assert from "node:assert/strict";
import { test } from "node:test";
import type { agent } from "../src/agent";
import { migrate, openDB } from "../src/db";
import { Store } from "../src/store";
import { Worker } from "../src/worker";
import { staticDirectoryRows } from "../src/static-directory";
import { operatingSites } from "../src/operating-sites";
import { corroboratedWorkContacts } from "../src/contact-search-plan";
import { scopedKeyContactReceipt } from "../src/key-contacts";
import { discoveryDossier, researchProfileDefaults } from "../src/company-discovery";
import { inputSchema, keyContactFollowupSchema } from "../src/domain";
import type { Dossier } from "../src/domain";

test("discovery persists seven facility leads as two eligible operators with three operating sites", async () => {
  const db = await openDB(":memory:");
  try {
    await migrate(db);
    const store = new Store(db);
    const { id } = await store.create("independent-operating-facilities", {
      country: "Brazil", type: "Cement plants", product: "Cement manufacturing", mode: "discover",
      notes: "Only currently operating producers. Decline trading and construction.", target: 2, minutes: 5,
    });
    await new Worker(store, null, undefined, undefined, 1, fixture as typeof agent,
      async () => { throw Error("no external reading in fixture"); }).tick(id);
    const cards = (await store.cards(id)).map(card => card.dossier as Dossier);
    const eligible = cards.filter(card => card.match === "matched");
    assert.deepEqual(eligible.map(card => card.name).sort(), ["Aurora Cimento Ltda", "Boreal Cimento Ltda"]);
    assert.deepEqual(eligible.flatMap(card => card.discoveryResult?.facilities ?? []).filter(site =>
      site.status === "operating").map(site => site.site).sort(), ["Leste", "Norte", "Sul"]);
    for (const name of ["Ceres", "Duna", "Estrela", "Foz"])
      assert.ok(!eligible.some(card => card.name.startsWith(name)), name);
  } finally { await db.close(); }
});

test("static directory rows retain two operators in one city and never execute page code", () => {
  const html = `<script>const states = [{nome:"West",grupos:[{nome:"Company A",cidades:["Porto"]},
    {nome:"Company B",cidades:["Porto"]}]}]; throw Error("never execute page code");</script>`;
  const rows = staticDirectoryRows(html);
  assert.deepEqual(rows.map(row => row.group).sort(), ["Company A", "Company B"]);
});

test("named contact requires employer and channel in the original, omitting group and permit channels", () => {
  const name = "Fictional Pump Works Ltd";
  const person = "Jane Example";
  const role = "Procurement Manager";
  const team = "https://pumps.example/team";
  const other = "https://sister.example/team";
  const direct = "jane@pumps.example";
  const permit = "jane.permits@pumps.example";
  const shared = "sac.br@pumps.example";
  const wrong = "jane.example@sister.example";
  const dossier = discoveryDossier(inputSchema.parse({country:"Fixture", product:"Industrial pumps"}), {
    name, website: "", reason: "",
  }, name, false);
  const populated: Dossier = { ...dossier, contacts: [
    ...[direct, shared, permit, wrong].map(channel => ({
      kind:"person" as const, name:person, role, channel, sourceUrl:channel === wrong ? other : team,
      status:"public work",
    })),
    {kind:"general",name:"",role:"switchboard",channel:"info@pumps.example",sourceUrl:team,status:"public work"},
  ]};
  const page = (url:string, title:string, text:string) => ({url,title,text,links:[]});
  const pages = new Map([[team,page(team,name,[
    `${name} - ${person} - ${role} - ${direct}`,
    `${name} - ${person} - ${role} - ${shared}`,
    `${name} - ${person} - ${role} - ${permit}`,
    "Channel purpose: environmental permits only.",
  ].join("\n"))], [other,page(other,"Other Legal Entity Ltd",`Other Legal Entity Ltd - ${person} - ${role} - ${wrong}`)]]);
  const result = corroboratedWorkContacts(populated,pages);
  assert.deepEqual(result.contacts.map(contact => contact.channel), [direct,"info@pumps.example"]);
});

test("only normal deep research gets a report-first default",()=>{
  const input = inputSchema.parse({country:"Fixture",product:"Industrial pumps",mode:"discover_contacts"});
  assert.equal(researchProfileDefaults(input).profileStrategy,"report_first_review");
  assert.equal(researchProfileDefaults({...input,mode:"discover"}).profileStrategy,undefined);
  assert.equal(researchProfileDefaults({...input,workflow:"customer-explore-plus"}).profileStrategy,undefined);
});

test("operating permits distinguish the landowner from the entity that operates the plant", () => {
  const owner = "Campo Belo Cimento Ltda";
  const operator = "Maior Cimento Ltda";
  const sourceUrl = "https://registry.example/operator-record";
  const sitesFor = (name: string, quote: string) => operatingSites({
    name, location: "Vila Nova", website: "", reason: "",
    discoveryRecord: { legalName: name, registrationId: "", registry: "",
      evidence: [{ quote, sourceUrl, basis: "original", supports: "both" }] },
  });
  const disputed = owner + " CNPJ 88.888.888/0001-88 owns the land in Vila Nova, and " +
    operator + " operates the Vila Nova cement plant.";
  assert.equal(sitesFor(owner, disputed).length, 0);
  assert.equal(sitesFor(operator, disputed).length, 1);
  assert.equal(sitesFor(owner, owner + " owns the land and operates the Vila Nova cement plant.").length, 1);
  assert.equal(sitesFor(owner, owner + " owns the property where " + operator +
    " operates the Vila Nova cement plant.").length, 0);
});

test("specialist preserves directly read office and historic channels with precise ownership", () => {
  const name = "Fixture Pump Works Ltd", person = "Jane Example";
  const sourceUrl = "https://fixture-pumps.example/contact";
  const email = "info@fixture-pumps.example", direct = "jane@fixture-pumps.example";
  const officePhone = "+1 202 555 0113", historicPhone = "+1 202 555 0141";
  const current = "Procurement Manager";
  const original = [name + " Switchboard " + officePhone, name + " Contact office " + email,
    name + " " + person + " " + current + " " + direct,
    name + " " + person + " former Purchasing Lead; 2022 annual report: " + historicPhone].join("\n");
  const d = discoveryDossier(inputSchema.parse({ country:"Fixture",product:"Pumps" }),
    { name, website:"",reason:"" },name,false);
  const contact = (channel: string, kind: "person" | "general", role: string) => ({
    name: kind === "person" ? person : "", channel, kind, role, sourceUrl, status: "public work",
  });
  const request = keyContactFollowupSchema.parse({ subject:name, contacts:[
    contact(email,"general","Contact office"), contact(officePhone,"general","Switchboard"),
    contact(direct,"person",current),contact(historicPhone,"person","former Purchasing Lead"),
  ],people:[],addresses:[],facts:[],website:"",websiteEvidence:{sourceUrl:"",quote:""},reviews:[],reassessment:null });
  const result = scopedKeyContactReceipt(request,d,new Map([[sourceUrl,{url:sourceUrl,title:name,text:original}]]))!;
  assert.deepEqual(result.disclosures?.map(item => [item.field,item.value]),
    [["office",email],["office",officePhone],["workEmail",direct]]);
  assert.match(result.contacts.find(item => item.channel === historicPhone)!.status,/2022.*待核/u);
});
