import assert from "node:assert/strict"
import test from "node:test"
import ExcelJS from "exceljs"
import { buildWorkbook } from "./excel"
import type { Company } from "./types"

test("builds a workbook with the company, contacts, news and summary sheets", async () => {
  const company: Company = {
    id: "ma-ciments",
    name: "=Ciments du Maroc",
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
    ["公司名录", "联系人", "企业动态", "任务摘要"],
  )
  const nameCell = workbook.getWorksheet("公司名录")?.getRow(2).getCell(2).value
  assert.equal(nameCell, "'=Ciments du Maroc")
  const sheet = workbook.getWorksheet("公司名录")
  assert.equal(sheet?.getRow(2).getCell(7).value, "https://www.cimentsdumaroc.com")
  assert.match(String(sheet?.getRow(2).getCell(15).value), /维基百科/)
})
