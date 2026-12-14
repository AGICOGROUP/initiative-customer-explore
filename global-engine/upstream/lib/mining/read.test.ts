import assert from "node:assert/strict"
import test from "node:test"
import { acceptRead, pagePlain, parseReadJson, readerProvider } from "./read"

test("prefers DeepSeek and otherwise uses GLM", () => {
  assert.equal(readerProvider({ NODE_ENV:"test", DEEPSEEK_API_KEY: "sk-deep", GLM_API_KEY: "sk-glm" } as NodeJS.ProcessEnv), "deepseek")
  assert.equal(readerProvider({ NODE_ENV:"test", GLM_API_KEY: "sk-glm" } as NodeJS.ProcessEnv), "glm")
  assert.equal(readerProvider({} as NodeJS.ProcessEnv), "")
})

test("keeps only contact details that appear in the page text", () => {
  const source = "Call +212 522 00 11 22 or sales@ciments.ma. Directeur commercial Samir Bennani."
  const accepted = acceptRead(source, {
    phones: ["+212 522 00 11 22", "+1 202 555 0100"],
    emails: ["sales@ciments.ma", "invented@example.com"],
    contacts: [
      { name: "Samir Bennani", title: "Directeur commercial", phone: "+212 522 00 11 22", email: "sales@ciments.ma" },
      { name: "Invented Person", title: "CEO", phone: "", email: "" },
    ],
  })
  assert.deepEqual(accepted.phones, ["+212 522 00 11 22"])
  assert.deepEqual(accepted.emails, ["sales@ciments.ma"])
  assert.equal(accepted.contacts.length, 1)
  assert.equal(accepted.contacts[0]?.name, "Samir Bennani")
  assert.equal(accepted.contacts[0]?.email, "sales@ciments.ma")
})

test("reads a JSON object from a fenced model reply and strips the page to text", () => {
  const facts = parseReadJson('```json\n{"phones":["+212500"],"emails":[],"contacts":[{"name":"Amina","title":"","phone":"","email":""}]}\n```')
  assert.deepEqual(facts.phones, ["+212500"])
  assert.equal(facts.contacts[0]?.name, "Amina")
  assert.equal(pagePlain("<style>a{}</style><p>Sales desk</p>"), "Sales desk")
})
