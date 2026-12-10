import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import type { Dossier } from "../src/domain";
import { customerSummaries } from "../src/customer-summary";
import { customerWorkbook } from "../src/customer-workbook";

const evidence = "https://example.test/proof";
function dossier(name: string, reg: string, site: string): Dossier {
  return {
    name, country:"越南", city:"Đà Nẵng", website:"https://example.test/company",
    business:"已披露主营水泥。另有粉磨设施。", contacts:[], addresses:[], facts:[], aliases:[],
    discoveryResult:{ registrationKey:reg, facilities:[{site}] },
  } as unknown as Dossier;
}
function person(name: string, channel: string) {
  const role="总经理";
  return {name,role,quote:name+" 总经理",sourceUrl:evidence,reason:"企业原文",
    channels:[{kind:"person" as const,name,role,channel,sourceUrl:evidence,status:"已核实"}]};
}

test("same registration keeps distinct sites and same-name different registration retains its row", () => {
  const cards = [
    {id:"1",dossier:dossier("同名企业","VN:1","厂址A")},
    {id:"2",dossier:dossier("同名企业","VN:1","厂址B")},
    {id:"3",dossier:dossier("同名企业","VN:2","厂址C")},
  ];
  const rows=customerSummaries(cards);
  assert.equal(rows.length,2);
  assert.deepEqual(rows.map(row=>row.sites),[["厂址A","厂址B"],["厂址C"]]);
});

test("Pro workbook has a distinct filterable row for each site while preserving the operator and contact columns", async () => {
  const value = dossier("同一运营法人","VN:1","北厂");
  const fields = {process:"grinding",capacity:"",date:"",quote:""};
  value.discoveryResult!.facilities = [
    {...fields,id:"north",site:"北厂",status:"operating",sourceUrl:evidence,quote:"同一运营法人运营北厂"},
    {...fields,id:"south",site:"南厂",status:"non_production",sourceUrl:evidence+"/south"},
  ];
  const incomplete = {...value,discoveryResult:{...value.discoveryResult!, facilities:[
    {...fields,id:"north",site:"北厂",status:"pending" as const,sourceUrl:""},
  ]}};
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(Uint8Array.from(await customerWorkbook([
    {id:"2",dossier:incomplete,created_at:"2026-12-09T01:00:00Z"},
    {id:"1",dossier:value,created_at:"2026-12-09T00:00:00Z"},
  ],true)).buffer);
  const sheet = book.worksheets[0];
  assert.equal(sheet.rowCount,3);
  assert.equal(sheet.getCell("B2").value,sheet.getCell("B3").value);
  assert.equal(sheet.getCell("Q2").value,"北厂");
  assert.equal(sheet.getCell("Q3").value,"南厂");
  assert.equal(sheet.getCell("R2").value,"实际在营");
  assert.equal(sheet.getCell("R3").value,"非生产");
  assert.equal(sheet.getCell("S2").hyperlink,evidence);
  assert.equal(sheet.getCell("S3").hyperlink,evidence+"/south");
  assert.equal(sheet.autoFilter,"A1:U3");
  assert.equal(sheet.getCell("T1").text,"公司公开转接 / 专用渠道");
  assert.equal(sheet.getCell("U1").text,"联系人线索（任职待核 / 历史）");
  assert.equal(sheet.getCell("A2").value,"未评级");
  assert.equal(sheet.getCell("K1").value,"关键联系人 2");
  assert.equal(sheet.getCell("N1").value,"邮箱 2");
  for (const address of ["K2", "L2", "M2", "N2"]) assert.equal(sheet.getCell(address).value, null);
});

test("contact grouping, office numbers, clickable website and literal spreadsheet cells", async () => {
  const value=dossier("=HYPERLINK(\"https://example.test\")","VN:1","厂址A");
  value.keyContacts={status:"found",specialist:"not_needed",people:[person("Văn","a@example.test"),person("Nguyễn","+84 111 222 333")]};
  value.contacts=[{kind:"general",name:value.name,role:"企业总机",channel:"+84 111 222 333",sourceUrl:evidence,status:"已核实"}];
  const rows=[{id:"1",dossier:value}];
  const [shown]=customerSummaries(rows);
  assert.deepEqual(shown.contacts.map(p=>[p.name,p.emails,p.phones]),[["Văn",["a@example.test"],[]],["Nguyễn",[],[]]]);
  assert.equal(shown.officePhones[0],"+84 111 222 333");
  const bytes=await customerWorkbook(rows);
  const book=new ExcelJS.Workbook();
  await book.xlsx.load(Uint8Array.from(bytes).buffer);
  const sheet=book.worksheets[0];
  assert.equal(sheet.getCell("B2").type,ExcelJS.ValueType.String);
  assert.equal(sheet.getCell("B2").value,value.name);
  assert.equal(sheet.getCell("E2").hyperlink,value.website);
  assert.equal(sheet.getCell("J2").value,"a@example.test");
  assert.equal(sheet.getCell("N2").value,"未核实");
  assert.equal(sheet.getCell("A2").font.size,14);
});



test("verified legacy aliases group same-site context but preserve distinct generic names and conflicts", () => {
  const facility=(id:string,site:string,sourceUrl:string)=>({id,site,sourceUrl,status:"pending" as const,date:"",process:"grinding",capacity:"",quote:""});
  const office = dossier("Sample Cement S.A.","","City A Grinding Mill");
  const plant = dossier("Sample Cement SA","","City A Grinding Mill");
  office.city="Capital";
  plant.city="City A";
  office.discoveryResult!.facilities=[facility("headquarters-key","City A Grinding Mill",evidence)];
  plant.discoveryResult!.facilities=[facility("plant-key","City A Grinding Mill",evidence+"/plant")];
  plant.discoveryResult!.evidence=[{sourceUrl:evidence,quote:"Sample Cement SA operates the City A Grinding Mill",basis:"original",supports:"both"}];
  const genericA=dossier("Regional Cement Ltd","reg-shared","Grinding Plant");
  const genericB=dossier("Regional Cement Ltd","reg-shared","Grinding Plant");
  genericA.city="North County"; genericB.city="South County";
  genericA.discoveryResult!.facilities=[facility("north","Grinding Plant",evidence+"/north")];
  genericB.discoveryResult!.facilities=[facility("south","Grinding Plant",evidence+"/south")];
  const collision=dossier("Sample Cement SA","other registry","City A Grinding Mill");
  const collision2=dossier("Sample Cement SA","second registry","City A Grinding Mill");
  const grouped=customerSummaries([{id:"a",dossier:office},{id:"b",dossier:plant},
    {id:"c",dossier:genericA},{id:"d",dossier:genericB}]);
  assert.deepEqual(grouped.map(row=>[row.cardIds,row.facilities.length]),[[["a","b"],1],[["c","d"],2]]);
  assert.equal(customerSummaries([{id:"e",dossier:collision},{id:"f",dossier:collision2}]).length,2);
});

test("historical identity uses shared named source records and keeps incidental references apart", () => {
  const entry = (sourceUrl: string, quote: string) => ({sourceUrl, quote, basis: "lead" as const, supports: "both" as const});
  const make = (name: string, city: string, refs: NonNullable<Dossier["discoveryResult"]>["evidence"]) => {
    const d = dossier(name, "", "");
    d.website = ""; d.city = city; d.discoveryResult!.evidence = refs;
    return d;
  };
  const official = "https://public.example/registry.pdf#page=4";
  const page = "https://authority.example/industrial.pdf#page=35";
  const quote = "Nord Mineral commenced actual cement production in the named grinding center in 2024";
  const hq = make("Nord Mineral", "City A", [entry(official, "Nord Mineral company registration"), entry(page, quote)]);
  const plant = make("Nord Mineral", "City B", [entry(official, "Nord Mineral SARL company filing"), entry(page, quote + ".")]);
  const unrelated = make("Nord Mineral", "City C", [entry(official, "Other Industrial Company filing"), entry(page, quote)]);
  const about = "https://operator.example/about";
  const site = "https://operator.example/plant";
  const full = make("Delta Region et Production S.A.", "City D", [
    entry(about,"Capital 30 100 000 crowns"), entry(site, "Delta Region operates the grinding plant"),
    entry("https://operator.example/","Delta Region et Production operates the facility"),
  ]);
  const short = make("Delta Region", "City D", [
    entry(about,"Capital 30100000 crowns"), entry(site, "Grinding output of 500 000 tons"),
  ]);
  const affiliate = make("Delta Region Services S.A.", "City D", full.discoveryResult!.evidence);
  const rows = [hq, plant, unrelated, full, short, affiliate].map((dossier, i) => ({id: String(i), dossier}));
  assert.deepEqual(customerSummaries(rows).map(row => row.cardIds), [["0","1"],["2"],["3","4"],["5"]]);
});

test("shared projection uses the latest verified website and keeps group mail separate", async () => {
  const old = dossier("Sample Cement SA","VN:450","Old Plant");
  const latest = dossier("Sample Cement SA","VN:450","New Plant");
  old.contacts = [{kind:"department",name:old.name,role:"集团转接",channel:"contact@group.example",sourceUrl:evidence,status:"已核实"}];
  latest.website = "https://cement.example/contact";
  latest.websiteEvidence = {sourceUrl:latest.website,quote:"Sample Cement SA corporate headquarters official website"};
  latest.keyContacts = {status:"found",specialist:"not_needed",people:[person("Lan Nguyen","lan@cement.example")]};
  const cards = [{id:"old",dossier:old,created_at:"2026-12-08T04:01:00Z"},
    {id:"latest",dossier:latest,created_at:"2026-12-09T04:01:00Z"}];
  const [company] = customerSummaries(cards);
  assert.equal(company.resultWebsite,latest.website);
  assert.deepEqual(company.resultOfficeEmails,[]);
  assert.deepEqual(company.contacts.map(x=>x.name),["Lan Nguyen"]);
  assert.deepEqual(company.keyPeople[0].channels.map(c=>c.channel),["lan@cement.example"]);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(Uint8Array.from(await customerWorkbook(cards)).buffer);
  assert.equal(book.worksheets[0].getCell("E2").hyperlink,company.resultWebsite);
  assert.equal(book.worksheets[0].getCell("F2").text,"未核实");
});
