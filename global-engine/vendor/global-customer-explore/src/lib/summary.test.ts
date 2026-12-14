import assert from "node:assert/strict"
import test from "node:test"
import { resultSummary } from "./summary"

test("counts companies, plant sites, websites, mailboxes and key contacts", () => {
  const summary = resultSummary([
    {
      address: "Casablanca",
      sites: ["Agadir", "Marrakech"],
      website: "https://www.cimentsdumaroc.com",
      emails: ["contact@cimentsdumaroc.com"],
      contacts: [{ name: "Amina", phone: "", email: "amina@cimentsdumaroc.com" }],
    },
    {
      address: "Oujda",
      sites: [],
      website: "https://pubs.usgs.gov/report.pdf",
      emails: [],
      contacts: [{ name: "Samir", phone: "", email: "" }],
    },
  ])
  assert.deepEqual(summary, { companies: 2, plants: 4, websites: 1, emails: 1, people: 2, reach: 1 })
})
