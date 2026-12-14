import assert from "node:assert/strict"
import test from "node:test"
import { resolveIndustry } from "../../data/industries"
import { resolveCountry } from "../gazetteer"
import { countryNames, countrySection, industrySearchWords, plantsFromSection } from "./lists"

test("searches cement with the short local word, not only the English phrase", () => {
  const words = industrySearchWords(resolveIndustry("水泥厂"), 50)
  assert.ok(words.some((word) => word.toLowerCase() === "cimenterie" || word.toLowerCase() === "ciment"))
  assert.equal(words.some((word) => word.toLowerCase() === "plant"), false)
})

test("reads cement plants listed under a country heading", () => {
  const country = resolveCountry("摩洛哥")
  assert.ok(country)
  const wikitext = `=== [[Nigeria]] ===
* [[Lagos]] ([[Dangote Cement]])
=== [[Morocco]] ===
* [[Casablanca]] ([[Holcim]])
* [[Settat]] ([[Holcim]])
* [[Temara]] ([[Votorantim Cimentos]])
* [[Beni Mellal]] ([[:fr:Ciments du Maroc|CIMAT]])
* [[Jorf Lasfar]] ([[Italcementi Group|Ciments du Maroc]])
* [[Oujda]] (Holcim)
=== [[Mozambique]] ===
* [[Maputo]] ([[Cimpor]])`
  const section = countrySection(wikitext, countryNames(country))
  const plants = plantsFromSection(section)
  assert.deepEqual(
    plants.map((plant) => plant.company),
    ["Holcim", "Holcim", "Votorantim Cimentos", "Ciments du Maroc", "Ciments du Maroc", "Holcim"],
  )
  assert.equal(plants[1]?.city, "Settat")
  assert.equal(plants.some((plant) => plant.city === "Lagos"), false)
})
