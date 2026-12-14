import assert from "node:assert/strict"
import test from "node:test"
import ExcelJS from "exceljs"
import { buildWorkbook } from "./excel"
import type { Company } from "./types"

test("builds a workbook with the company, contacts, news and summary sheets", async () => {
  const company: Company = {
    id: "ma-ciments",
    name: "=Ciments du Maroc",
    brandNames:["Atlas"],groupRelations:["Atlas Holdings 控股"],registeredName:"Atlas Industries Ltd",signingNotes:["签约方待核"],
    country: "摩洛哥",
    countryCode: "MA",
    industry: "水泥厂",
    address: "Casablanca",
    sites: ["Oujda"],
    website: "https://www.cimentsdumaroc.com",
    phones: ["+212522000000"],
    emails: ["contact@cimentsdumaroc.com"],
    contacts: [{ name: "Amina Tazi", title: "Directrice", phone: "", email: "a@cimentsdumaroc.com", source: "https://www.cimentsdumaroc.com/contact" }],
    developments: [{ date: "2026-03-01", title: "收购完成", publisher: "Le Desk", url: "https://example.com/news" }],
    sources: [{ label: "维基百科", url: "https://fr.wikipedia.org/wiki/Ciments_du_Maroc" }],
    notes: [],
    completeness: 85,
  }
  const file = await buildWorkbook({
    country: "摩洛哥",
    industry: "水泥厂",
    createdAt: "2026-12-04 12:00 CST",
    companies: [company],
    reports: [{ source: "维基百科", ok: true, count: 1, detail: "核对到 1 家企业条目" }],
  })
  assert.equal(file.subarray(0, 2).toString(), "PK")
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(file as unknown as ExcelJS.Buffer)
  assert.deepEqual(
    workbook.worksheets.map((sheet) => sheet.name),
    ["客户清单", "公司名录", "联系人", "企业动态", "任务摘要"],
  )
  const sheet=workbook.getWorksheet("客户清单")!
  const field=(name:string)=>sheet.getRow(2).getCell((sheet.getRow(1).values as string[]).indexOf(name)).value
  assert.equal(field("邮箱 A"),"a@cimentsdumaroc.com")
  assert.equal(field("品牌 / 合同线索名称"),"Atlas")
  assert.equal(field("控股集团 / 关系"),"Atlas Holdings 控股")
  assert.equal(field("登记主体 / 签约注意"),"Atlas Industries Ltd · 签约方待核")
  const nameCell = workbook.getWorksheet("公司名录")?.getRow(2).getCell(2).value
  assert.equal(nameCell,"Atlas")
  for(const tab of ["客户清单","公司名录","联系人","企业动态"]){
    const headers=workbook.getWorksheet(tab)!.getRow(1).values as string[]
    assert.ok(!headers.includes("公司名称"))
    assert.ok(headers.includes("登记主体 / 签约注意"))
  }
})
