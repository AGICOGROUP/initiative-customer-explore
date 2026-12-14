import assert from "node:assert/strict"
import test from "node:test"
import { contactView } from "./contact-quality"
import type { Contact } from "./types"

const contact = (name: string, title = "CEO", source = "https://firm.test/leadership"): Contact =>
  ({ name, title, source, phone: "", email: "" })

test("does not publish names and direct lines extracted from an untraceable search packet", () => {
  const legacy = [
    contact("has kept excellent relations", "Managing Director", "https://documents1.worldbank.org/curated/multi0page.txt"),
    contact("Disclaimer In line with", "CEO", "https://api.deepseek.com"),
    contact("Justin Haines", "CEO", "https://api.deepseek.com"),
    contact("Jane Jones"),
  ]
  assert.deepEqual(contactView({ contacts: legacy }).contacts, [legacy[3]])
  assert.equal(legacy.length, 4)
})

test("retains attributed people and flags conflicting claims to the current executive role", () => {
  const contacts = [
    contact("Jane Jones"), contact("Jean Martin", "Directeur général"),
    contact("Anne Smith", "Former CEO"), contact("Jo Lee", "Sales Director"),
  ]
  assert.deepEqual(contactView({ contacts }).contacts.map(person => person.title),
    ["CEO（现任待核）", "Directeur général（现任待核）", "Former CEO", "Sales Director"])
})
