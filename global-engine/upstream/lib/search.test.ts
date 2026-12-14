import assert from "node:assert/strict"
import test from "node:test"
import { matchesLeadQuery } from "./search"
import type { Company } from "./types"

function company(extra: Partial<Company> = {}): Company {
  return {
    id: "br-votorantim",
    name: "Votorantim Cimentos",
    country: "巴西",
    countryCode: "BR",
    industry: "水泥",
    address: "São Paulo",
    sites: ["Barroso, Minas Gerais", "Cubatão"],
    website: "https://www.votorantimcimentos.com.br",
    phones: ["+55 11 0000"],
    emails: ["contato@example.com"],
    contacts: [{ name: "Ana Ribeiro", title: "Diretora Comercial", phone: "", email: "ana.ribeiro@example.com", source: "" }],
    developments: [],
    sources: [],
    notes: [],
    completeness: 70,
    ...extra,
  }
}

test("matches a company name, a person, and a plant city", () => {
  const row = company()
  assert.equal(matchesLeadQuery(row, "votorantim"), true)
  assert.equal(matchesLeadQuery(row, "Ana Ribeiro"), true)
  assert.equal(matchesLeadQuery(row, "diretora"), true)
  assert.equal(matchesLeadQuery(row, "cubatao"), true)
  assert.equal(matchesLeadQuery(row, "ana barroso"), true)
  assert.equal(matchesLeadQuery(row, "Lafarge"), false)
  assert.equal(matchesLeadQuery(row, "   "), true)
})
