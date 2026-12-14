import test from "node:test";
import assert from "node:assert/strict";
import { applyHit, hasDirect } from "./attribution";
import type { Company } from "../types";
const base: Company = {
  id: "acme",
  name: "Acme",
  country: "英国",
  countryCode: "GB",
  industry: "",
  website: "https://acme.test",
  address: "",
  sites: [],
  contacts: [],
  notes: [],
  developments: [],
  sources: [],
  completeness: 0,
  emails: [],
  phones: [],
};
test("a report about the buyer does not assign its CEO to the purchase target", () => {
  const c = structuredClone(base);
  applyHit(c, {
    title: "Acme acquisition",
    url: "https://industry.test/a",
    summary: "",
    snippet: "",
    content: "Parent Group CEO: Jane Jones. The company acquired Acme.",
  });
  assert.equal(c.contacts.length, 0);
});
test("a company's shared inbox is kept separately from a named direct email", () => {
  const c = structuredClone(base);
  c.contacts = [
    {
      name: "Jane Jones",
      title: "CEO",
      source: "https://acme.test/team",
      email: "",
      phone: "",
    },
  ];
  applyHit(c, {
    title: "Acme team",
    url: "https://acme.test/team",
    snippet: "",
    summary: "",
    content: "Jane Jones | info@acme.test\nJane Jones jane.jones@acme.test",
  });
  assert.ok(c.emails.includes("info@acme.test"));
  assert.ok(c.contacts.every((p) => p.email !== "info@acme.test"));
  assert.equal(c.contacts[0].email, "jane.jones@acme.test");
  assert.equal(hasDirect({ ...c.contacts[0], email: "info@acme.test" }), false);
});
test("never promotes fragments of a leadership biography into named people",()=>{
 const c=structuredClone(base)
 applyHit(c,{title:"Acme leadership",url:"https://acme.test/board",snippet:"",summary:"",content:"the CEO of Infracorp. Tauseef is, CEO of the subsidiary."})
 assert.deepEqual(c.contacts,[])
})
test("keeps a role and public company email from the right page without borrowing a direct number", () => {
  const c = structuredClone(base);
  applyHit(c, {
    title: "Acme management", url: "https://acme.test/team", snippet: "", summary: "",
    content: "CEO: Jane Jones\nCompany: info@acme.test",
  });
  applyHit(c, {
    title: "Acme deal", url: "https://press.test/deal", snippet: "", summary: "",
    content: "CEO: Rebecca Long\nAcme is a supplier.\nRebecca Long direct: +44 1234 567890",
  });
  assert.deepEqual(c.contacts.map(({ name, source, phone }) => ({ name, source, phone })),
    [{ name: "Jane Jones", source: "https://acme.test/team", phone: "" }]);
  assert.deepEqual(c.emails, ["info@acme.test"]);
});
