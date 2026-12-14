import {identityCells,identityLabels} from "./company-identity"
import ExcelJS from "exceljs"
import { safeCell } from "./merge"
import { companyPortrait } from "./portrait"
import type { ExportTask } from "./types"

const INK = "FF1E3330"
const PAPER = "FFF7F1E6"
const COPPER = "FF8C4A2F"
const LINE = "FFE4D8C8"
const WHITE = "FFFFFBF5"

function styleHeader(row: ExcelJS.Row) {
  row.height = 22
  row.eachCell((cell) => {
    cell.font = { name: "Calibri", bold: true, color: { argb: WHITE }, size: 14 }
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
  const portraitColumn = headers.indexOf("企业画像")
  rows.forEach((row, index) => {
    const added = sheet.addRow(row.map((value) => safeCell(value)))
    added.eachCell((cell) => styleBody(cell, index + 1))
    if (portraitColumn === -1) added.height = 32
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
  workbook.creator = "AGICO"
  workbook.created = new Date(task.createdAt || Date.now())
  const companies = task.companies || []
  writeSheet(workbook, "客户清单", ["企业初评",...identityLabels,"国家 / 区域","地址 / 厂址","官网","公司邮箱","关键联系人 A","职位 A","电话 A","邮箱 A","关键联系人 B","职位 B","电话 B","邮箱 B","企业画像","公司电话 / 转接"],
    companies.map(c=>{
      const [a,b]=c.contacts
      return ["待评",...identityCells(c),c.country,join([c.address,...c.sites].filter(Boolean)),c.website,join(c.emails),
        a?.name||"",a?.title||"",a?.phone||"",a?.email||"",b?.name||"",b?.title||"",b?.phone||"",b?.email||"",companyPortrait(c),join(c.phones)]
    }),[12,32,38,44,18,48,36,32,24,24,22,30,24,24,22,30,56,24])

  writeSheet(
    workbook,
    "公司名录",
    [
      "序号",
      ...identityLabels,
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
      return [
        String(index + 1),
        ...identityCells(company),
        company.country,
        company.industry,
        company.address,
        join(company.sites),
        company.website,
        join(company.phones),
        join(company.emails),
        primary?.name || "",
        primary?.title || "",
        [primary?.email, primary?.phone].filter(Boolean).join(" / "),
        join(rest),
        companyPortrait(company),
        company.sources.map((source) => (source.url ? `${source.label} ${source.url}` : source.label)).join("\n"),
        `${company.completeness}%`,
        join(company.notes),
      ]
    }),
    [6, 32, 38, 44, 14, 14, 36, 32, 32, 20, 28, 16, 18, 18, 28, 32, 46, 36, 12, 28],
  )

  const contacts = companies.flatMap((company) =>
    company.contacts.map((contact) => [
      ...identityCells(company),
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
    [...identityLabels, "国家或地区", "联系人", "职务", "电话", "邮箱", "来源页面"],
    contacts.length ? contacts : [["（本次没有从公开页面识别到具名联系人）", "", "", "", "", "", ""]],
    [32, 38, 44, 14, 18, 20, 18, 28, 42],
  )

  const news = companies.flatMap((company) =>
    company.developments.map((item) => [...identityCells(company), item.date, item.title, item.publisher, item.url]),
  )
  writeSheet(
    workbook,
    "企业动态",
    [...identityLabels, "日期", "动态", "媒体", "链接"],
    news.length ? news : [["（本次没有检索到近四年的公开动态）", "", "", "", ""]],
    [32, 38, 44, 14, 56, 22, 46],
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
