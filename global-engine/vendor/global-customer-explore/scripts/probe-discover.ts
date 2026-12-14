import { discoverCompanies } from "../src/lib/mining/discover"
import { enrichCompany } from "../src/lib/mining/enrich"

async function main() {
const started = Date.now()
const result = await discoverCompanies("摩洛哥", "水泥厂", 12)
console.log("discover_ms", Date.now() - started)
console.log(result.resolved.interpretation)
for (const report of result.reports) console.log("-", report.source, report.ok, report.count, report.detail)
console.log("companies", result.companies.length)
for (const company of result.companies) {
  console.log("*", company.name)
  console.log("   web", company.website)
  console.log("   addr", company.address.slice(0, 120))
  console.log("   phone", company.phones.join(" | "), "mail", company.emails.join(" | "), "news", company.developments.length)
}

const target = result.companies.find((company) => /ciments du maroc/i.test(company.name)) || result.companies.find((company) => company.website)
if (target) {
  const enrichedStarted = Date.now()
  const enriched = await enrichCompany(target)
  console.log("enrich_ms", Date.now() - enrichedStarted)
  console.log("ENRICHED", enriched.name)
  console.log(" address", enriched.address)
  console.log(" phones", enriched.phones.join(" | "))
  console.log(" emails", enriched.emails.join(" | "))
  console.log(" contacts", enriched.contacts.map((contact) => `${contact.name} / ${contact.title} / ${contact.email} / ${contact.phone}`).join(" ;; "))
  console.log(" news", enriched.developments.map((item) => `${item.date} ${item.title} (${item.publisher})`).join("\n  "))
  console.log(" score", enriched.completeness)
}
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
