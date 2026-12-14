import assert from "node:assert/strict"
import test from "node:test"
import { allowWebsite, publicHttpUrl, websiteAllowed } from "./http"

test("website enrichment only follows hosts found in this search", () => {
  assert.equal(websiteAllowed("https://evil.example/contact"), false)
  allowWebsite("https://www.cimentsdumaroc.com/fr")
  assert.equal(websiteAllowed("https://cimentsdumaroc.com/contact"), true)
  assert.equal(publicHttpUrl("javascript:alert(1)"), "")
  assert.equal(publicHttpUrl("http://user:pass@evil.example"), "")
  assert.ok(publicHttpUrl("https://www.cimentsdumaroc.com/fr").startsWith("https://"))
})
