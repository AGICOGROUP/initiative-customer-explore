import assert from "node:assert/strict"
import test from "node:test"
import { obviouslyNotCompany } from "./news"
import { namesToDrop, withoutDropped } from "./screen"

test("rejects rankings, headlines, measurements and table headers", () => {
  assert.equal(obviouslyNotCompany("水泥网数据：全球水泥产能 TOP100排行榜（2025）"), true)
  assert.equal(obviouslyNotCompany("Ciment : NOVACIM rejoint l' APC, renforçant la capacité de production nationale"), true)
  assert.equal(obviouslyNotCompany("NOx dans les fumées : 500 mg/Nm3 (89,2 g/s)"), true)
  assert.equal(obviouslyNotCompany("Raison Sociale Capacité Annuelle Production Ciment"), true)
  assert.equal(obviouslyNotCompany("Acquisition d' Asment de Témara et de Grabemaro : Ciments du Maroc consolide son leadership"), true)
  assert.equal(obviouslyNotCompany("LafargeHolcim Maroc"), false)
  assert.equal(obviouslyNotCompany("Novacim (Ouled Ghanem)"), false)
  assert.equal(obviouslyNotCompany("Asment de Temara (Temara)"), false)
  assert.equal(obviouslyNotCompany("水泥厂（Mzoudia）"), false)
})

test("drops only names the model returned, and ignores a wipeout", () => {
  const names = ["LafargeHolcim Maroc", "NOx dans les fumées : 500 mg/Nm3"]
  assert.deepEqual(namesToDrop('{"drop":["NOx dans les fumées : 500 mg/Nm3"]}', names), ["NOx dans les fumées : 500 mg/Nm3"])
  assert.deepEqual(namesToDrop('{"drop":["LafargeHolcim Maroc","NOx dans les fumées : 500 mg/Nm3"]}', names), [])
  const kept = withoutDropped(
    names.map((name) => ({ name })),
    ["NOx dans les fumées : 500 mg/Nm3"],
  )
  assert.deepEqual(
    kept.map((item) => item.name),
    ["LafargeHolcim Maroc"],
  )
})
