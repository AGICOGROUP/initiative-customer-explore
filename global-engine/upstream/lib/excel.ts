import ExcelJS from "exceljs"
import { safeCell } from "./merge"
import { companyPortrait } from "./portrait"
import { isSourceDocument, officialWebsite } from "./site"
import type { ExportTask } from "./types"

const INK = "FF1E3330"
const PAPER = "FFF7F1E6"
const COPPER = "FF8C4A2F"
const LINE = "FFE4D8C8"
const WHITE = "FFFFFBF5"

function styleHeader(row: ExcelJS.Row) {
  row.height = 22
  row.eachCell((cell) => {
    cell.font = { name: "Calibri", bold: true, color: { argb: WHITE }, size: 11 }
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: INK } }
    cell.alignment = { vertical: "middle", wrapText: true }
    cell.border = {
      bottom: { style: "thin", color: { argb: COPPER } },
    }
  })
}

function styleBody(cell: ExcelJS.Cell, rowIndex: number) {
  cell.font = { name: "Calibri", size: 11, color: { argb: "FF241C16" } }
  cell.alignment = { vertical: "top", wrapText: true }
  if (rowIndex % 2 === 0) {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: PAPER } }
  }
  cell.border = {
    bottom: { style: "hair", color: { argb: LINE } },
  }
}

function sourceLines(company: { website: string; sources: { label: string; url: string }[] }): string {
  const lines = company.sources.map((source) => (source.url ? `${source.label} ${source.url}` : source.label))
  if (company.website && isSourceDocument(company.website)) {
    const bare = company.website.split("#")[0]
    if (!lines.some((line) => line.includes(bare))) lines.push(`信息来源 ${company.website}`)
  }
  return lines.join("\n")
}

function writeSheet(
  workbook: ExcelJS.Workbook,
  name: string,
  headers: string[],
  rows: string[][],
  widths: number[],
) {
  const sheet = workbook.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }] })
  sheet.addRow(headers)
  styleHeader(sheet.getRow(1))
  rows.forEach((row, index) => {
    const added = sheet.addRow(row.map((value) => safeCell(value)))
    added.eachCell((cell) => styleBody(cell, index + 1))
    added.height = 32
  })
  widths.forEach((width, index) => {
    sheet.getColumn(index + 1).width = width
  })
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: Math.max(1, rows.length + 1), column: headers.length },
  }
  sheet.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, paperSize: 9 }
  return sheet
}

function join(values: string[]): string {
  return values.filter(Boolean).join("\n")
}

export async function buildWorkbook(task: ExportTask): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  workbook.creator = "环球拓客"
  workbook.created = new Date(task.createdAt || Date.now())
  const companies = task.companies || []

  writeSheet(
    workbook,
    "公司名录",
    [
      "序号",
      "公司名称",
      "国家或地区",
      "行业领域",
      "地址",
      "其他地址或厂区",
      "官方网站",
      "公司电话",
      "公司邮箱",
      "关键联系人",
      "职位",
      "联系人邮箱/电话",
      "其他关键联系人",
      "企业画像",
      "信息来源",
      "信息完整度",
      "备注",
    ],
    companies.map((company, index) => {
      const primary = company.contacts[0]
      const rest = company.contacts.slice(1).map((contact) => {
        return [contact.name, contact.title, contact.phone, contact.email].filter(Boolean).join(" / ")
      })
      const news = company.developments.map((item) => {
        const head = [item.date, item.title].filter(Boolean).join(" ")
        return item.publisher ? `${head}（${item.publisher}）` : head
      })
      return [
        String(index + 1),
        company.name,
        company.country,
        company.industry,
        company.address,
        join(company.sites),
        officialWebsite(company.website),
        join(company.phones),
        join(company.emails),
        primary?.name || "",
        primary?.title || "",
        [primary?.email, primary?.phone].filter(Boolean).join(" / "),
        join(rest),
        companyPortrait(company) || join(news),
        sourceLines(company),
        `${company.completeness}%`,
        join(company.notes),
      ]
    }),
    [6, 28, 14, 14, 36, 32, 32, 20, 28, 16, 18, 18, 28, 32, 46, 36, 12, 28],
  )

  const contacts = companies.flatMap((company) =>
    company.contacts.map((contact) => [
      company.name,
      company.country,
      contact.name,
      contact.title,
      contact.phone,
      contact.email,
      contact.source,
    ]),
  )
  writeSheet(
    workbook,
    "联系人",
    ["公司名称", "国家或地区", "联系人", "职务", "电话", "邮箱", "来源页面"],
    contacts.length ? contacts : [["（本次没有从公开页面识别到具名联系人）", "", "", "", "", "", ""]],
    [28, 14, 18, 20, 18, 28, 42],
  )

  const news = companies.flatMap((company) =>
    company.developments.map((item) => [company.name, item.date, item.title, item.publisher, item.url]),
  )
  writeSheet(
    workbook,
    "企业动态",
    ["公司名称", "日期", "动态", "媒体", "链接"],
    news.length ? news : [["（本次没有检索到近四年的公开动态）", "", "", "", ""]],
    [28, 14, 56, 22, 46],
  )

  const withPhone = companies.filter((company) => company.phones.length || company.contacts.some((contact) => contact.phone)).length
  const withEmail = companies.filter((company) => company.emails.length || company.contacts.some((contact) => contact.email)).length
  const withContact = companies.filter((company) => company.contacts.length).length
  const withNews = companies.filter((company) => company.developments.length).length
  writeSheet(
    workbook,
    "任务摘要",
    ["项目", "内容"],
    [
      ["查询国家或地区", task.country],
      ["查询行业或企业类型", task.industry],
      ["任务时间", task.createdAt],
      ["公司数量", String(companies.length)],
      ["有电话的公司", String(withPhone)],
      ["有邮箱的公司", String(withEmail)],
      ["有关键联系人的公司", String(withContact)],
      ["有近年动态的公司", String(withNews)],
      ["来源说明", (task.reports || []).map((report) => `${report.source}：${report.detail}`).join("\n")],
      ["使用说明", "表内只保留从公开页面提取到的信息。空白表示这次没有找到，不是零值，也不要据此认为该公司没有该项资料。导出前请人工复核电话、邮箱和联系人。"],
    ],
    [24, 88],
  )

  const file = await workbook.xlsx.writeBuffer()
  return Buffer.from(file)
}
