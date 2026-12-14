import assert from "node:assert/strict"
import test from "node:test"
import { isSourceDocument, officialWebsite } from "./site"

test("treats reports as sources and keeps a company homepage", () => {
  const report = "https://pubs.usgs.gov/myb/vol3/2019/myb3-2019-africa-middle-east.pdf#154#184#154"
  assert.equal(isSourceDocument(report), true)
  assert.equal(officialWebsite(report), "")
  assert.equal(officialWebsite("https://www.cimentsdumaroc.com/fr"), "https://www.cimentsdumaroc.com/fr")
  assert.equal(officialWebsite("https://www.concrete365.com/n/52634971585305001.html"), "")
  assert.equal(officialWebsite("https://mp.weixin.qq.com/s?__biz=1"), "")
})
