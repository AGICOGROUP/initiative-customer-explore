import assert from "node:assert/strict"
import test from "node:test"
import { qualifyRecord } from "./qualify"

test("keeps a company and a cement plant, drops cities museums and lists", () => {
  assert.equal(
    qualifyRecord({ name: "Ciments du Maroc", description: "subsidiary of Heidelberg Materials in Marocco" }).kind,
    "company",
  )
  assert.equal(
    qualifyRecord({
      name: "Mzoudia works",
      description: "industrial",
      fromMap: true,
      industryHit: true,
    }).kind,
    "plant",
  )
  assert.equal(qualifyRecord({ name: "Nam Định", description: "city in Nam Định Province, Vietnam" }).keep, false)
  assert.equal(qualifyRecord({ name: "Textile industry in China", description: "economic sector" }).keep, false)
  assert.equal(qualifyRecord({ name: "Vietnam Museum", description: "Museum in Vietnam", industryHit: true }).keep, false)
  assert.equal(qualifyRecord({ name: "Category:Machine guns of Germany", description: "machine gun" }).keep, false)
  assert.equal(qualifyRecord({ name: "(Waiting Room with) Stroking Machine", description: "sculpture" }).keep, false)
  assert.equal(
    qualifyRecord({ name: "Vinatex", description: "", fromCategory: true }).kind,
    "company",
  )
})
