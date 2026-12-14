import assert from "node:assert/strict"
import test from "node:test"
import { websiteAllowed } from "../http"
import { enrichCompany } from "./enrich"
import type { Company } from "../types"

test("does not allowlist a website supplied on the enrich request", async () => {
  const company: Company = {
    id: "x",
    name: "Zz",
    country: "摩洛哥",
    countryCode: "MA",
    industry: "水泥厂",
    address: "",
    sites: [],
    website: "http://evil.example/contact",
    phones: [],
    emails: [],
    contacts: [],
    developments: [],
    sources: [],
    notes: [],
    completeness: 0,
  }
  assert.equal(websiteAllowed("http://evil.example/contact"), false)
  await enrichCompany(company)
  assert.equal(websiteAllowed("https://evil.example/contact"), false)
  assert.equal(websiteAllowed("http://evil.example/contact"), false)
})
