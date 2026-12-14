import assert from "node:assert/strict"
import test from "node:test"
import { extractPageFacts, interestingLinks } from "./extract"

const HTML = `<!doctype html><html><body>
<script type="application/ld+json">
{"@type":"Organization","name":"Ciments du Maroc","email":"contact@cimentsdumaroc.com","telephone":"+212 522 765 400","address":{"@type":"PostalAddress","streetAddress":"Rue Azilal","addressLocality":"Casablanca","addressCountry":"MA"}}
</script>
<a href="mailto:sales@cimentsdumaroc.com">mail</a>
<a href="tel:%2B212522859450%C3%A059">+212 522 85 94 50 à 59</a>
<p>621, boulevard Panoramique - BP 20150 Casablanca. Vous êtes un professionnel du BTP, de l’immobilier ou de la distribution intervenant sur le marché.</p>
<p>email address: presse-contact@cimar.co.ma</p>
<a href="/fr/contact">Contact</a>
<a href="https://evil.example/contact">外部</a>
<p>Directeur général : Mohamed Chaibi</p>
<p>电话：0522 76 54 32</p>
<img src="sprite@2x.png"/>
</body></html>`

test("extracts organization facts and a named executive", () => {
  const facts = extractPageFacts(HTML, "https://www.cimentsdumaroc.com/fr")
  assert.ok(facts.emails.includes("contact@cimentsdumaroc.com"))
  assert.ok(facts.emails.includes("sales@cimentsdumaroc.com"))
  assert.equal(facts.emails.some((email) => email.includes("png")), false)
  assert.ok(facts.phones.some((phone) => phone.includes("212") && !phone.includes("à")))
  assert.equal(facts.phones.some((phone) => /[a-zà]/i.test(phone)), false)
  assert.ok(facts.addresses.some((address) => address.includes("Casablanca")))
  const street = facts.addresses.find((address) => /boulevard Panoramique/i.test(address)) || ""
  assert.match(street, /Casablanca/)
  assert.equal(/professionnel|vous êtes/i.test(street), false)
  assert.equal(facts.addresses.some((address) => address.includes("@")), false)
  assert.ok(facts.contacts.some((contact) => contact.name.includes("Mohamed") && contact.title.includes("Directeur")))
})

test("keeps contact links on the same site", () => {
  const links = interestingLinks(HTML, "https://www.cimentsdumaroc.com/fr")
  assert.deepEqual(links, ["https://www.cimentsdumaroc.com/fr/contact"])
})
