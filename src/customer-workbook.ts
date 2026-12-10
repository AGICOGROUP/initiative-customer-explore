import ExcelJS from "exceljs";
import { customerSummaries } from "./customer-summary";

type Cards = Parameters<typeof customerSummaries>[0];
const missing = "未核实";
const safe = (value: string) => (value || missing).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/gu, "").slice(0, 32767).toWellFormed();

export async function customerWorkbook(cards: Cards, facilityRows = false) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("客户清单", {views:[{state:"frozen", xSplit:1, ySplit:1}]});
  const customers = customerSummaries(cards);
  const headers = [
    "评级", "公司名称", "国家 / 区域", "地址", "官网", "公司邮箱",
    "关键联系人 1", "职位 1", "电话 1", "邮箱 1",
    "关键联系人 2", "职位 2", "电话 2", "邮箱 2",
    "企业画像", "企业电话",
  ];
  const facilityColumn = headers.length + 1;
  if (facilityRows) headers.push("物理厂址", "厂址状态", "厂址证据");
  headers.push("公司公开转接 / 专用渠道", "联系人线索（任职待核 / 历史）");
  sheet.addRow(headers);
  const widths = [12,37,27,50,37,35,26,31,24,35,26,31,24,35,63,24,
    ...(facilityRows ? [44,16,29] : []),50,52];
  sheet.columns = headers.map((_, index) => ({width:widths[index]}));
  const header = sheet.getRow(1);
  header.height = 32;
  header.font = {name:"Microsoft YaHei",size:14,color:{argb:"FFFFFFFF"},bold:true};
  header.fill = {type:"pattern",pattern:"solid",fgColor:{argb:"FF254739"}};
  header.alignment = {vertical:"middle",wrapText:true};
  const dataRows = customers.flatMap(customer => {
    const facilities = facilityRows && customer.facilities.length ? customer.facilities : [undefined];
    return facilities.map(facility=>({customer,facility}));
  });
  const statuses = {operating:"实际在营",closed:"停产",project:"项目阶段",non_production:"非生产",pending:"待核"};
  for (const {customer,facility} of dataRows) {
    const address = [...customer.addresses, ...(!facilityRows ? customer.sites.map(site => "厂站：" + site) : [])].join("\n");
    const website = customer.resultWebsite;
    const emails = customer.resultOfficeEmails;
    const values = [customer.grade || "未评级",customer.name,customer.region,address,website,emails.join("\n")];
    for (const person of [customer.contacts[0], customer.contacts[1]]) {
      values.push(person?.name ?? "",person?.role ?? "",person?.phones.join("\n") ?? "",person?.emails.join("\n") ?? "");
    }
    const disclosedRoles = customer.contactLeads.map(item=>[
      item.date && (/^\d{4}$/u.test(item.date) ? item.date + " 年报告" : item.date),
      item.name,item.value,item.purpose,item.sourceUrl].filter(Boolean).join(" · "));
    values.push([customer.profile,...disclosedRoles].filter(Boolean).join("\n"),customer.officePhones.join("\n"));
    if (facilityRows) values.push(facility?.site ?? "",facility ? statuses[facility.status] ?? "待核" : "",
      facility?.sourceUrl ? "打开厂址原文" : "");
    values.push(customer.routingChannels.map(item=>[item.purpose,item.value,item.sourceUrl,
      item.reviewBasis === "indexed-cross-reference" ? item.recordKey : ""].filter(Boolean).join(" · ")).join("\n"),
      disclosedRoles.join("\n"));
    const row = sheet.addRow(values.map(safe));
    // The optional second person remains a genuinely empty group when absent.
    if (!customer.contacts[1]) for (let column=11; column<=14; column++) row.getCell(column).value=null;
    row.font = {name:"Microsoft YaHei",size:14,color:{argb:"FF172F25"}};
    row.alignment = {vertical:"top",wrapText:true};
    const lines = Math.max(...values.map((value, index) => value.split("\n").reduce((sum, line) => {
      const width = [...line].reduce((n, character) => n + (/[^\u0000-\u00FF]/u.test(character) ? 2 : 1), 0);
      return sum + Math.max(1, Math.ceil(width / Math.floor(widths[index] * .82)));
    }, 0)));
    row.height = Math.min(408, Math.max(25, lines * 20));
    if (row.number % 2 === 0) row.fill = {type:"pattern",pattern:"solid",fgColor:{argb:"FFF1F6F2"}};
    if (website) {
      const cell = row.getCell(5);
      const label = customer.websiteKind || (customer.contactFillWebsite ? "" : "网站线索（归属待核）");
      cell.value = {text:safe([label,website].filter(Boolean).join(" · ")),hyperlink:website};
      cell.font = {name:"Microsoft YaHei",size:14,color:{argb:"FF1559AA"},underline:true};
    }
    if (facility?.sourceUrl && URL.canParse(facility.sourceUrl)) {
      const source = new URL(facility.sourceUrl);
      if (["http:","https:"].includes(source.protocol) && !source.username && !source.password) {
        const cell = row.getCell(facilityColumn+2);
        cell.value = {text:"打开厂址原文",hyperlink:source.href};
        cell.font = {name:"Microsoft YaHei",size:14,color:{argb:"FF1559AA"},underline:true};
      }
    }
  }
  sheet.autoFilter = {from:{row:1,column:1},to:{row:sheet.rowCount,column:headers.length}};
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
