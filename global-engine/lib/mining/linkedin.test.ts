import assert from "node:assert/strict"
import test from "node:test"
import { contactFromLinkedIn } from "./linkedin"

test("reads a public LinkedIn title into a name and job title", () => {
  const contact = contactFromLinkedIn({
    title: "Sergio Pacheco - Gerente de Certificação de Produto - CIMAR | LinkedIn",
    url: "https://www.linkedin.com/in/sergio-pacheco",
    snippet: "CIMAR",
    summary: "",
    content: "",
  })
  assert.equal(contact?.name, "Sergio Pacheco")
  assert.match(contact?.title || "", /Gerente/)
  assert.equal(contact?.source, "https://www.linkedin.com/in/sergio-pacheco")
})

test("ignores LinkedIn company pages when looking for a person", () => {
  const contact = contactFromLinkedIn({
    title: "CIMAR | LinkedIn",
    url: "https://www.linkedin.com/company/cimar",
    snippet: "",
    summary: "",
    content: "",
  })
  assert.equal(contact, null)
})
