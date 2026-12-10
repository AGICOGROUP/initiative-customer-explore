import assert from "node:assert/strict";
import test from "node:test";
import {
  dossierPeople,
  contactPriority,
  profileTags,
  recentOperatingFact,
} from "../src/dossier-presentation";
import type { Dossier } from "../src/domain";

const source = "https://example.test/team";
const fact = (claim: string, quote: string): Dossier["facts"][number] => ({
  kind: "fact",
  category: "联系渠道",
  claim,
  quote,
  sourceUrl: source,
  eventDate: "",
});

test("verified people retain their own channels, including people with no direct contact or title", () => {
  const people = [
    {
      name: "Lara Neves",
      role: "Plant Manager",
      sourceUrl: source,
      quote: "Lara Neves, Plant Manager",
    },
    { name: "Marta Lima", role: "", sourceUrl: source, quote: "Marta Lima" },
  ];
  const contact: Dossier["contacts"][number] = {
    name: "Ivo Costa",
    role: "Director",
    channel: "ivo@example.test",
    kind: "person",
    sourceUrl: source,
    status: "公开",
  };
  const result = dossierPeople({ people, contacts: [contact], facts: [] });
  assert.deepEqual(
    result.map((p) => [p.name, p.role, p.channels.map((c) => c.channel)]),
    [
      ["Ivo Costa", "Director", ["ivo@example.test"]],
      ["Lara Neves", "Plant Manager", []],
      ["Marta Lima", "", []],
    ],
  );
});

test("legacy promotion requires a named role pair in its own source excerpt", () => {
  const facts = [
    fact(
      "核心人物：Lara Neves 为管理合伙人。",
      "LARA NEVES - Sócio-Administrador - 04/07/2022",
    ),
    fact(
      "核心人物：Bruno Reis 担任厂长。",
      "Erica Lemos — Plant Manager; Bruno Reis",
    ),
    fact(
      "核心人物：Victor Faris 曾任总经理。",
      "Victor Faris — Managing Director",
    ),
    fact("核心人物：Sales Team 负责咨询。", "Sales Team — Director"),
    fact("主营产品：Mona Hales。", "Mona Hales — Director"),
  ];
  assert.deepEqual(
    dossierPeople({ contacts: [], facts }).map((p) => [p.name, p.role]),
    [["LARA NEVES", "Sócio-Administrador"]],
  );
  assert.equal(dossierPeople({ people: [], contacts: [], facts }).length, 1);
});

test("accent variants join a person's own channels and dated or external contacts stay out of the shortlist", () => {
  const contacts: Dossier["contacts"] = [
    {
      name: "Past Seller",
      role: "销售",
      channel: "old@example.test",
      kind: "person",
      sourceUrl: source,
      status: "历史联系邮箱",
    },
    {
      name: "External Seller",
      role: "外部代理",
      channel: "agent@example.test",
      kind: "person",
      sourceUrl: source,
      status: "公开",
    },
    {
      name: "JOSE  LIMAO",
      role: "商务",
      channel: "jose@example.test",
      kind: "person",
      sourceUrl: source,
      status: "公开",
    },
  ];
  const people = [
    {
      name: "José Limão",
      role: "商务",
      quote: "José Limão, comercial",
      sourceUrl: source,
    },
  ];
  const ranked = dossierPeople({ people, contacts, facts: [] });
  assert.deepEqual(
    ranked.map((p) => [p.name, p.channels[0]?.channel]),
    [["José Limão", "jose@example.test"]],
  );
});

test("current, dated operations include attributable projects but exclude other actors, registration and future plans", () => {
  const dossier = {
    name: "Luna Precast Ltd",
    aliases: ["Luna Precast"],
    facts: [] as Dossier["facts"],
  };
  const event: Dossier["facts"][number] = {
    ...fact(
      "2026 年参与项目供货",
      "Luna Precast supplied concrete to the bridge.",
    ),
    category: "项目与采购角色",
    eventDate: "2026-06-01",
  };
  const today = new Date("2026-11-25T12:00:00Z");
  assert.equal(
    recentOperatingFact({ ...dossier, facts: [event] }, today),
    event,
  );
  for (const change of [
    { quote: "Luna Precast reported that Orion supplied the concrete." },
    { eventDate: "" },
    { quote: "Panels were delivered to Luna Precast." },
    {
      claim: "网页载有该公司简介",
      quote: "Company profile",
      category: "相关业务活跃" as const,
    },
    { eventDate: "2026-11-26" },
    { eventDate: "2024-11-24" },
    { eventDate: "2026-02-30" },
    { claim: "税务登记：登记为存续", category: "相关业务活跃" as const },
    { claim: "拟投产预制构件生产线" },
    { kind: "inference" as const },
  ])
    assert.equal(
      recentOperatingFact(
        { ...dossier, facts: [{ ...event, ...change }] },
        today,
      ),
      undefined,
    );
});

test("dated factory quality output requires the same verified factory and original report month", () => {
  const dossier = { name: "Fixture Cement Ltd", aliases: [], facts: [] as Dossier["facts"] };
  const identity = { ...fact("厂站归属", "ABC - Fábrica Laguna | Fixture Cement Ltd"), category: "主体与地点" as const,
    sourceUrl: "https://supplier.example/plant.pdf" };
  const output = { ...fact("每月质量控制证书", "TIPO/CLASSE: CPII-F 32\nFÁBRICA: ABC - FÁBRICA DE LAGUNA\nMÊS/ANO: MAIO/2026"),
    category: "相关业务活跃" as const, eventDate: "2026-05", sourceUrl: "https://supplier.example/output.pdf" };
  const today = new Date("2026-11-25T12:00:00Z");
  assert.equal(recentOperatingFact({ ...dossier, facts: [identity, output] }, today), output);
  assert.equal(recentOperatingFact({ ...dossier, facts: [output] }, today), undefined);
  assert.equal(recentOperatingFact({ ...dossier, facts: [identity, { ...output, eventDate: "2026-06" }] }, today), undefined);
  assert.equal(recentOperatingFact({ ...dossier, facts: [{ ...identity, sourceUrl: "https://unrelated.example/" }, output] }, today), undefined);
});

test("stale grade tags and restricted-purpose addresses cannot become profile tags or preferred contacts", () => {
  assert.deepEqual(
    profileTags([
      "客户等级：AA",
      "常规开发",
      " C1级客户 ",
      "C1（待核实）",
      "B档",
      "B类客户",
      "预制厂",
      "预制厂",
    ]),
    ["预制厂"],
  );
  const base = { kind: "department" as const, name: "Luna", role: "公开邮箱" };
  assert.equal(
    contactPriority({ ...base, channel: "financeiro@example.test" }),
    3,
  );
  assert.equal(
    contactPriority({ ...base, channel: "office@contabilidade.example" }),
    3,
  );
  assert.equal(
    contactPriority({ ...base, channel: "comercial@example.test" }),
    0,
  );
});
