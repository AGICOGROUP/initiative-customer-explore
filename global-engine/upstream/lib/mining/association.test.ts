import assert from "node:assert/strict"
import test from "node:test"
import { associationMembers } from "./association"

test("reads cement association members and skips the navigation", () => {
  const members = associationMembers(`
Nos membres
ASMENT DE TEMARA
Route de Casablanca, Aïn Attig – 12040 Témara
www.cimentsdumaroc.com
CIMENTS DE L'ATLAS CIMAT
www.cimat.ma
HOLCIM MAROC
https://www.holcim.ma/
`)
  assert.deepEqual(
    members.map((item) => item.name),
    ["ASMENT DE TEMARA", "CIMENTS DE L'ATLAS CIMAT", "HOLCIM MAROC"],
  )
  assert.equal(members[1]?.website, "https://www.cimat.ma")
})
