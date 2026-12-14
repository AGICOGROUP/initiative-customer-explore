import assert from "node:assert/strict"
import test from "node:test"
import { cementPlantName, cementPlantNote } from "./gem"
import { operatorName } from "./enrich"

test("names a cement plant from its owner and the place left in the tracker title", () => {
  assert.equal(
    cementPlantName("LafargeHolcim Maroc Bouskoura Cement Plant", "LafargeHolcim Maroc SA"),
    "LafargeHolcim Maroc（Bouskoura）",
  )
  assert.equal(cementPlantName("Asment de Témara Temara Cement Plant", "Asment de Temara SA"), "Asment de Temara（Temara）")
})

test("writes operating status and capacity into the plant note", () => {
  assert.equal(cementPlantNote("operating", 3.1, "Mtpa", "Casablanca-Settat"), "全球水泥与混凝土追踪：在产，水泥产能 3.1 Mtpa，位于 Casablanca-Settat")
})

test("uses the operator, not the plant city, when the next source searches", () => {
  assert.equal(operatorName("LafargeHolcim Maroc（Bouskoura）"), "LafargeHolcim Maroc")
  assert.equal(operatorName("Holcim (Casablanca)"), "Holcim")
})
