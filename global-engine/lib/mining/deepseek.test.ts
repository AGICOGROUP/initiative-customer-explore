import assert from "node:assert/strict"
import test from "node:test"
import { planSearch } from "../gazetteer"
import { clipQuery, coverageQueries, draftFromSearchHit, hitsFromSearchBody, nextDryStreak, reviewRoundQueries, sourceDrafts } from "./deepseek"
import { mergeDrafts } from "../merge"

test("never admits web titles as operators merely because a snippet says cimento", () => {
  const plan = planSearch("巴西","水泥厂")!
  for (const [title,url] of [
    ["41,2%", "https://repository.example.br/paper.pdf"],
    ["49576", "https://disclosures.ifc.org/project-detail/SII/49576"],
    ["喜报", "https://mp.weixin.qq.com/s/news"],
    ["巴西水泥制造行业开公司有什么条件？", "https://example.com/question"],
    ["Anunciamos investimento de R$ 260 milhões em nova linha de moagem de nossa fábrica em Xambioá (TO)", "https://www.votorantimcimentos.com.br/news/example"],
    ["PAC – obras em fábricas de cimento", "https://example.gov.br/projects/pac"],
  ]) assert.equal(draftFromSearchHit({title,url,snippet:"cimento",summary:"",content:""},plan),null,title)
})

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

test("recovers operators from regulator and company material without treating the heading as a company", () => {
  const plan = planSearch("巴西","水泥厂")!
  const from = (title:string,url:string,snippet:string) => ({title,url,snippet,summary:"",content:""})
  const hits = [
    from("49576","https://disclosures.ifc.org/project-detail/ESRS/49576/votorantim-c-ii",
      "Founded in 1936, Votorantim Cimentos (VC) is a cement company in Brazil and operates cement plants."),
    from("Anunciamos investimento em nova linha de moagem","https://www.votorantimcimentos.com.br/noticia/xambioa",
      "Votorantim Cimentos opera a fábrica de cimento em Xambioá, Brasil."),
    from("Lista de fabricantes","https://regulator.example.br/publication",
      "Ferro-Cimento produz cimento no Brasil. Cimento Dois fabrica cimento no Brasil. Publicadora Ltda é fornecedora de equipamentos para fábrica de cimento no Brasil."),
    from("工厂经营许可公示","https://regulator.example.br/notice","水泥甲公司在巴西运营水泥厂。"),
    from("Identification de l’exploitant","https://regulator.example.br/operator",
      "Ciments Sol exploite une cimenterie au Brésil."),
  ]
  const drafts=sourceDrafts(hits,plan,"测试原文")
  const companies=mergeDrafts(drafts,plan.industry,plan.country,20)
  assert.deepEqual(new Set(companies.map(c=>c.name)),new Set(["Votorantim Cimentos","Ferro-Cimento","Cimento Dois","水泥甲公司","Ciments Sol"]))
  const operator=companies.find(c=>c.name==="Votorantim Cimentos")!
  assert.equal(operator.sources.length,2)
  assert.equal(operator.developments.length,2)
  assert.equal(operator.website,"")
  assert.deepEqual(operator.emails,[])
})

test("retains short and alphanumeric owners, but splits exact names with different established seats", () => {
  const steel = planSearch("巴西","steel")!
  const make=(title:string,snippet:string,url="https://registry.example.br/record")=>({title,snippet,url,summary:"",content:""})
  const companies=sourceDrafts([
    make("Perfil de operações","Gerdau manufactures steel in Brazil."),
    make("Public record","3M manufactures industrial steel products in Brazil.","https://registry.example.br/other"),
  ],steel,"原文")
  assert.deepEqual(companies.map(c=>c.name),["Gerdau","3M"])
  const plan=planSearch("巴西","水泥厂")!
  const drafts=sourceDrafts([
    make("North file","Cimento Sol operates a cement plant in Brazil, headquartered in City North, Brazil."),
    make("South file","Cimento Sol operates a cement plant in Brazil, headquartered in City South, Brazil.","https://registry.example.br/south"),
  ],plan,"原文")
  assert.equal(mergeDrafts(drafts,plan.industry,plan.country,20).length,2)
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
      snippet: "Ciments du Maroc exploite une cimenterie au Maroc",
      summary: "",
      content: "",
    },
    plan!,
  )
  assert.equal(company?.name, "Ciments du Maroc")
  assert.equal(company?.website, "https://www.cimentsdumaroc.com/fr")
  assert.equal(wiki?.website, "")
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
  assert.equal(nextDryStreak(2, 4), 0)
  const coverage = coverageQueries(plan!)
  assert.ok(coverage.some((query) => /certification|broyage|association|enquête|moagem|registry|licence|xi măng/i.test(query)))
  assert.ok(coverage.every((query) => query.length <= 128))
})
