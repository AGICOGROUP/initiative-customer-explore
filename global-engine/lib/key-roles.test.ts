import test from "node:test";
import assert from "node:assert/strict";
import { mergeRoles, pageKey, recoverRolePassages } from "./key-roles";
import { hasDirect } from "./mining/attribution";
import type { Company } from "./types";
const c: Company = {
  id: "a",
  country: "PT",
  countryCode: "PT",
  industry: "textiles",
  name: "Autumn Mills",
  address: "Porto",
  sites: ["Site B"],
  website: "",
  contacts: [],
  phones: [],
  emails: [],
  notes: [],
  sources: [],
  developments: [],
  completeness: 0,
};
const url = "https://autumnmills.example/team",
  quote =
    "Autumn Mills Maria Silva Diretora maria@autumnmills.example 234567890";
const ref = { url, quote },
  direct = [
    { ...ref, kind: "email" as const, value: "maria@autumnmills.example" },
  ];
const person = {
  ...ref,
  name: "Maria Silva",
  title: "Diretora",
  status: "current" as const,
  corroboration: { url: "", quote: "" },
  direct,
};
const pages = new Map([
  [pageKey(url), { url, title: "Autumn Mills", snippet: quote }],
]);
const answer = {
  id: "a",
  website: "https://autumnmills.example",
  channels: [],
  people: [person],
};
test("仅恢复同一来源的真实姓名与职位，拒绝跨来源拼接",()=>{
 const a=structuredClone(answer);
 a.people[0].quote="Maria Silva (Diretora) ... 伪摘要";
 a.people[0].direct[0].url="https://unseen.example/";
 recoverRolePassages(c,a,pages);
 const r=mergeRoles(c,a,pages).company;
 assert.equal(r.contacts[0].title,"Diretora");
 assert.equal(r.contacts[0].email,"");
 assert.equal(r.contacts[0].source,url);
});
test("证据绑定本人，重复补查幂等且厂址保持", () => {
  const first = mergeRoles(c, answer, pages).company;
  assert.ok(hasDirect(first.contacts[0]));
  assert.equal(first.contacts[0].title, "Diretora");
  assert.deepEqual(mergeRoles(first, answer, pages).company, first);
  assert.deepEqual(first.sites, c.sites);
  assert.equal(c.contacts.length, 0);
});
test("转接不能计为本人直联", () => {
  const a = {
    ...ref,
    kind: "phone" as const,
    value: "234567890",
    department: "office",
  };
  const r = mergeRoles(
    c,
    { ...answer, channels: [a], people: [{ ...person, direct: [a] }] },
    pages,
  ).company;
  assert.equal(r.phones[0], a.value);
  assert.ok(!hasDirect(r.contacts[0]));
  assert.match(r.notes[0], /转接/);
});
test("错主体、无来源、伪造引文不入档", () => {
  assert.throws(() => mergeRoles(c, { ...answer, id: "b" }, pages));
  assert.equal(mergeRoles(c, answer, new Map()).company.contacts.length, 0);
  assert.equal(
    mergeRoles(c, { ...answer, people: [{ ...person, title: "CEO" }] }, pages)
      .company.contacts[0].title,
    "职位未公开（任职待核）",
  );
});
test("历史和冲突保留真实工作渠道但不作当前直联", () => {
  const result = mergeRoles(
    c,
    { ...answer, people: [{ ...person, status: "conflict" }] },
    pages,
  ).company;
  assert.match(result.contacts[0].title, /待核/);
  assert.ok(!hasDirect(result.contacts[0]));
  assert.equal(result.contacts[0].email, direct[0].value);
  const old = mergeRoles(
    c,
    { ...answer, people: [{ ...person, status: "former" }] },
    pages,
  ).company;
  assert.match(old.contacts[0].title, /历史任职/);
  assert.equal(old.contacts[0].email, direct[0].value);
  assert.equal(hasDirect(old.contacts[0]), false);
  const latest = mergeRoles(
    old,
    { ...answer, people: [{ ...person, direct: [] }] },
    pages,
  ).company;
  assert.equal(latest.contacts[0].email, "");
  assert.equal(latest.contacts[1].email, direct[0].value);
});
test("仅采纳有原文的名称关系，保留已有登记主体",()=>{
 const quote="Autumn Mills trading as Amber Mills, controlled by Atlas Group, Autumn Ltd";
 const refs=[{kind:"brand" as const,value:"Amber Mills",quote,url},{kind:"group" as const,value:"controlled by Atlas Group",quote,url},{kind:"registered" as const,value:"Autumn Ltd",quote,url},{kind:"brand" as const,value:"invented",quote,url}];
 const p=new Map([[pageKey(url),{url,title:c.name,snippet:quote}]]);
 const result=mergeRoles(c,{...answer,identities:refs},p).company;
 assert.deepEqual(result.brandNames,["Amber Mills"]);
 assert.deepEqual(result.groupRelations,["controlled by Atlas Group"]);
 assert.equal(result.registeredName,"Autumn Ltd");
 assert.equal(mergeRoles({...c,registeredName:"Other Ltd"},{...answer,identities:refs},p).company.registeredName,"Other Ltd");
});
test("集团、厂名、共享品牌不能单独证明任职，登记主体原文能通过",()=>{
 const input={...c,registeredName:"Alpha Ltd",name:"Alpha Ltd",brandNames:["Orchid"],sharedNames:["Orchid"],groupRelations:["Delta Group"],alternateNames:["North Plant","Old Works"]};
 for(const org of ["Delta Group","North Plant","Old Works","Orchid","Alpha Ltd"]){
   const text=org+" Maria Silva Diretora";
   const hit=mergeRoles(input,{...answer,people:[{...person,quote:text,direct:[]}]},new Map([[pageKey(url),{url,title:org,snippet:text}]]));
   assert.equal(hit.company.contacts.length,org==="Alpha Ltd"?1:0);
 }
});
test("无职位保留已公开电话", () => {
  const p = {
    ...person,
    title: "",
    direct: [{ ...ref, kind: "phone" as const, value: "234567890" }],
  };
  const r = mergeRoles(c, { ...answer, people: [p] }, pages).company;
  assert.equal(r.contacts[0].phone, "234567890");
  assert.match(r.contacts[0].title, /职位未公开/);
});
test("禁止从相似邮箱推断个人直联", () => {
  const altered = quote.replace("maria@", "m.aria@");
  const r = mergeRoles(
    c,
    answer,
    new Map([[pageKey(url), { url, title: "Autumn Mills", snippet: altered }]]),
  ).company;
  assert.equal(r.contacts[0].email, "");
});
