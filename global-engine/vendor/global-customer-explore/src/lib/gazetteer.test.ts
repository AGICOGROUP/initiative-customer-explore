import assert from "node:assert/strict"
import test from "node:test"
import { industryBaseDetail, industryBaseTitle } from "../data/industries"
import { mentionsCountry, planSearch, resolveCountry } from "./gazetteer"

test("resolves Morocco from Chinese, French, English and the code", () => {
  assert.equal(resolveCountry("摩洛哥")?.iso2, "MA")
  assert.equal(resolveCountry("Maroc")?.iso2, "MA")
  assert.equal(resolveCountry("morocco")?.iso2, "MA")
  assert.equal(resolveCountry("MA")?.iso2, "MA")
  assert.equal(resolveCountry("  摩洛哥北部 ")?.iso2, "MA")
})

test("does not treat a short code as part of a longer word", () => {
  assert.notEqual(resolveCountry("marketing")?.iso2, "MA")
})

test("names the industry table after the field that was typed", () => {
  assert.equal(industryBaseTitle("水泥厂"), "水泥厂底表")
  assert.equal(industryBaseTitle("纺织"), "纺织厂底表")
  assert.match(industryBaseDetail("纺织"), /纺织/)
  assert.doesNotMatch(industryBaseDetail("纺织"), /水泥/)
  assert.equal(industryBaseTitle("物流"), "物流公司底表")
})

test("plans cement search terms for Morocco", () => {
  const plan = planSearch("摩洛哥", "水泥厂")
  assert.ok(plan)
  assert.equal(plan?.industry.id, "cement")
  assert.match(plan?.news || "", /cimenterie/i)
  assert.match(plan?.wikidata[0] || "", /^ciment /i)
  assert.doesNotMatch(plan?.wikidata.join(" ") || "", /水泥/)
  assert.equal(mentionsCountry("entreprise marocaine de ciment", plan!.country), true)
  assert.equal(mentionsCountry("a French cement group", plan!.country), false)
})
