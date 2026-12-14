import assert from "node:assert/strict"
import test from "node:test"
import { planSearch } from "../gazetteer"
import { clipQuery, coverageQueries, draftFromSearchHit, hitsFromSearchBody, nextDryStreak, reviewRoundQueries } from "./deepseek"

test("keeps http results and drops other schemes", () => {
  const hits = hitsFromSearchBody({
    results: [
      { title: "Ciments du Maroc", url: "https://www.cimentsdumaroc.com", snippet: "ciment", summary: "", content: "" },
      { title: "Bad", url: "javascript:alert(1)", snippet: "ciment", summary: "", content: "" },
    ],
  })
  assert.equal(hits.length, 1)
  assert.equal(hits[0]?.url, "https://www.cimentsdumaroc.com")
})

test("turns a cement search hit into a company and skips encyclopedia hosts", () => {
  const plan = planSearch("摩洛哥", "水泥厂")
  assert.ok(plan)
  const company = draftFromSearchHit(
    {
      title: "Ciments du Maroc | Accueil",
      url: "https://www.cimentsdumaroc.com/fr",
      snippet: "Cimenterie au Maroc",
      summary: "",
      content: "",
    },
    plan!,
  )
  const wiki = draftFromSearchHit(
    {
      title: "Ciments du Maroc",
      url: "https://fr.wikipedia.org/wiki/Ciments_du_Maroc",
      snippet: "cimenterie",
      summary: "",
      content: "",
    },
    plan!,
  )
  assert.equal(company?.name, "Ciments du Maroc")
  assert.equal(company?.website, "https://www.cimentsdumaroc.com/fr")
  assert.equal(wiki?.website, "")
  const story = draftFromSearchHit(
    {
      title: "巴西Cimento Itambé投产60万吨水泥熟料项目",
      url: "https://www.cei.cn/defaultsite/s/article/2025/09/02/story.html",
      snippet: "水泥熟料项目投产",
      summary: "",
      content: "",
    },
    plan!,
  )
  assert.equal(story, null)
  const year = draftFromSearchHit(
    {
      title: "2025-2032年环境法律报告",
      url: "https://ngoenvironment.com/zh/2025-2032-nian-huanjing-falu",
      snippet: "环境法律 company",
      summary: "",
      content: "",
    },
    plan!,
  )
  assert.equal(year, null)
  const job = draftFromSearchHit(
    {
      title: "CIMAT recrute un ingénieur procédé cimenterie",
      url: "https://www.rekrute.com/offre-emploi-cimat-123.html",
      snippet: "entreprise de ciment au Maroc",
      summary: "",
      content: "",
    },
    plan!,
  )
  assert.equal(job, null)
  assert.equal(clipQuery("x".repeat(200)).length, 128)
})

test("review rounds change the wording and stop after three empty rounds", () => {
  const plan = planSearch("巴西", "水泥厂")
  assert.ok(plan)
  const regions = ["São Paulo", "Minas Gerais", "Bahia"]
  const first = reviewRoundQueries(plan!, regions, 0)
  const second = reviewRoundQueries(plan!, regions, 1)
  assert.ok(first.length >= 1)
  assert.notEqual(first[0], second[0])
  assert.ok([...first, ...second].every((query) => query.length <= 128))
  assert.equal(nextDryStreak(0, 0), 1)
  assert.equal(nextDryStreak(2, 0), 3)
  assert.equal(nextDryStreak(2, 0, 1), 2)
  assert.equal(nextDryStreak(2, 4), 0)
  const coverage = coverageQueries(plan!)
  assert.ok(coverage.some((query) => /certification|broyage|association|enquête|moagem|registry|licence|xi măng/i.test(query)))
  assert.ok(coverage.every((query) => query.length <= 128))
})
