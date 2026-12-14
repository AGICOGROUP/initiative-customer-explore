import assert from "node:assert/strict"
import test from "node:test"
import { resolveIndustry } from "../data/industries"
import { resolveCountry } from "./gazetteer"
import { mergeDrafts, safeCell, type Draft } from "./merge"

function draft(name: string, extra: Partial<Draft> = {}): Draft {
  return {
    name,
    address: "",
    website: "",
    phones: [],
    emails: [],
    contacts: [],
    developments: [],
    sources: [],
    sites: [],
    notes: [],
    ...extra,
  }
}

test("keeps plants at different addresses as separate rows", () => {
  const country = resolveCountry("摩洛哥")
  const industry = resolveIndustry("水泥厂")
  assert.ok(country)
  const companies = mergeDrafts(
    [
      draft("LafargeHolcim Maroc", {
        website: "https://www.lafargeholcim.ma",
        address: "Casablanca",
        sources: [{ label: "维基百科", url: "https://fr.wikipedia.org/wiki/Lafarge" }],
      }),
      draft("Usine Holcim Oujda", {
        address: "Oujda, Maroc",
        sources: [{ label: "开放街道地图", url: "https://www.openstreetmap.org/way/1" }],
      }),
      draft("Cimenterie", { address: "Mzoudia, Chichaoua, Maroc" }),
    ],
    industry,
    country!,
    20,
  )
  assert.equal(companies.length, 3)
  assert.ok(companies.some((company) => /LafargeHolcim/.test(company.name)))
  assert.ok(companies.some((company) => company.address.includes("Oujda")))
  assert.ok(companies.some((company) => company.name.includes("水泥厂")))
})

test("folds one company's plants onto a single row", () => {
  const country = resolveCountry("巴西")
  const industry = resolveIndustry("水泥厂")
  assert.ok(country)
  const companies = mergeDrafts(
    [
      draft("Votorantim Cimentos（Barroso）", { address: "Barroso, Minas Gerais" }),
      draft("Votorantim Cimentos（Cubatão）", { address: "Cubatão, São Paulo" }),
      draft("Votorantim Cimentos", { website: "https://www.votorantimcimentos.com.br" }),
      draft("Cimentos do Brasil（Cantagalo）", { address: "Cantagalo" }),
    ],
    industry,
    country!,
    20,
  )
  assert.equal(companies.length, 2)
  const votorantim = companies.find((company) => /Votorantim/.test(company.name))
  assert.ok(votorantim)
  assert.equal(votorantim.name, "Votorantim Cimentos")
  const places = [votorantim.address, ...votorantim.sites].join(" | ")
  assert.match(places, /Barroso/)
  assert.match(places, /Cubat/)
  assert.equal(companies.filter((company) => /Cimentos do Brasil|Cantagalo/.test(`${company.name} ${company.address} ${company.sites.join(" ")}`)).length, 1)
  const tagged = mergeDrafts(
    [
      draft("Votorantim Cimentos", { address: "Barroso", notes: ["厂区编号：P1", "运营方：Votorantim Cimentos"] }),
      draft("Votorantim Cimentos", { address: "Cubatão", notes: ["厂区编号：P2", "运营方：Votorantim Cimentos"] }),
    ],
    industry,
    country!,
    20,
  )
  assert.equal(tagged.length, 2)
  const taggedPlaces = tagged.map((company) => company.address).join(" | ")
  assert.match(taggedPlaces, /Barroso/)
  assert.match(taggedPlaces, /Cubat/)
  const separate = mergeDrafts(
    [
      draft("Votorantim Cimentos", { address: "Barroso", notes: ["厂区编号：P1"] }),
      draft("Cimento Apodi", { address: "Quixeré", notes: ["厂区编号：P2"] }),
    ],
    industry,
    country!,
    20,
  )
  assert.equal(separate.length, 2)
})

test("merges spelling variants of the same company name", () => {
  const country = resolveCountry("摩洛哥")
  const industry = resolveIndustry("水泥厂")
  const repeated = mergeDrafts(
    [
      draft("Ciments du Maroc", { website: "https://www.cimentsdumaroc.com" }),
      draft("Ciment de Maroc", { address: "Casablanca" }),
      draft("Ciment du Maroc"),
    ],
    industry,
    country!,
    20,
  )
  assert.equal(repeated.length, 1)
  assert.equal(repeated[0]?.name, "Ciments du Maroc")
})

test("merges the same company found by website and by news", () => {
  const country = resolveCountry("摩洛哥")
  const industry = resolveIndustry("水泥厂")
  const companies = mergeDrafts(
    [
      draft("Ciments du Maroc", { website: "https://www.cimentsdumaroc.com/fr" }),
      draft("Ciments du Maroc", {
        developments: [{ date: "2026-03-01", title: "收购完成", publisher: "Le Desk", url: "https://example.com" }],
      }),
    ],
    industry,
    country!,
    10,
  )
  assert.equal(companies.length, 1)
  assert.equal(companies[0].name, "Ciments du Maroc")
  assert.match(companies[0].website, /cimentsdumaroc/)
  assert.equal(companies[0].developments.length, 1)
  assert.equal(companies[0].notes.some((note) => note.includes("没有给出运营公司")), false)
})

test("prefixes spreadsheet formulas", () => {
  assert.equal(safeCell("=cmd|'/c calc'!A0"), "'=cmd|'/c calc'!A0")
  assert.equal(safeCell("Ciments du Maroc"), "Ciments du Maroc")
})
