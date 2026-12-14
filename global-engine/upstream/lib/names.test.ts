import assert from "node:assert/strict"
import test from "node:test"
import { parseRssItems, repeatedNames, withinRecentYears } from "./names"

test("finds a company repeated across headlines", () => {
  const titles = [
    "Ciments du Maroc décroche en Bourse - Medias24",
    "Ciments du Maroc : hausse du chiffre d’affaires - Telquel",
    "Ciments du Maroc annonce une acquisition - Le Desk",
    "Le marché de la construction reste dynamique - L'Economiste",
  ]
  const names = repeatedNames(titles)
  assert.ok(names.some((name) => name.includes("Ciments du Maroc")))
})

test("parses a news item and keeps recent dates", () => {
  const xml = `<?xml version="1.0"?><rss><channel><title>Google Actualités</title><item><title>Ciments du Maroc : résultats - Le Matin</title><pubDate>Fri, 04 Dec 2026 08:00:00 GMT</pubDate><link>https://news.example/cimar</link></item></channel></rss>`
  const items = parseRssItems(xml)
  assert.equal(items.length, 1)
  assert.match(items[0].title, /Ciments du Maroc/)
  assert.equal(withinRecentYears(items[0].date, 4, new Date("2026-12-04T00:00:00Z")), true)
  assert.equal(withinRecentYears("Tue, 01 Jan 2019 00:00:00 GMT", 4, new Date("2026-12-04T00:00:00Z")), false)
})
