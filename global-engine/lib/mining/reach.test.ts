import assert from "node:assert/strict"
import test from "node:test"
import { needsContactFill } from "../contacts"
import { annotateEmail, annotatePhone } from "./reach"

test("asks to fill companies with no person or no way to reach them", () => {
  assert.equal(needsContactFill({ contacts: [] }), true)
  assert.equal(needsContactFill({ contacts: [{ name: "Ana", title: "Sales", phone: "", email: "", source: "" }] }), true)
  assert.equal(needsContactFill({ contacts: [{ name: "Ana", title: "Sales", phone: "", email: "ana@firm.com", source: "" }] }), false)
})

test("marks a switchboard number and a shared inbox", () => {
  assert.equal(annotatePhone("+55 11 4000 1000", "Telephone switchboard +55 11 4000 1000"), "总机转接 +55 11 4000 1000")
  assert.equal(annotatePhone("+55 11 98888 1000", "Direct mobile +55 11 98888 1000"), "+55 11 98888 1000")
  assert.equal(annotateEmail("sales@firm.com"), "公共邮箱 sales@firm.com")
  assert.equal(annotateEmail("ana@firm.com"), "ana@firm.com")
})
