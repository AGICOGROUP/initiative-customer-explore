import { strict as assert } from "node:assert";
import { test } from "node:test";
import { contactNavigationLinks, contactProofCarryover, contactSourceExcerpt, followUpReadKey } from "../src/deepseek-follow-up";

test("long disclosures retain the issuer and the late named contact block", () => {
  const contact = "Mara Example — Operations Director   mara@example.test   +1 202 555 0108";
  const text = "Example Cement Ltd. " + "Business description. ".repeat(600) + contact;
  assert.ok(contactSourceExcerpt(text).startsWith("Example Cement Ltd."));
  assert.ok(contactSourceExcerpt(text).includes(contact));
  assert.ok(contactSourceExcerpt(text).length <= 6500);
});

test("the contact route receives the official sales page already read for a different field exactly once",()=>{
  const sale="https://www.example.test/sales/global-sales-contacts";
  const round={id:"keyContact:0",query:"",fields:["keyContact"],priorUrls:[sale],
    priorReadUrls:[sale,"https://directory.example/sales"],observe: async()=>{}};
  assert.deepEqual(contactProofCarryover("https://www.example.test/",round),[sale]);
  assert.deepEqual(contactProofCarryover("https://www.example.test/",{...round,reusedContactUrls:[sale]}),[]);
  assert.deepEqual(contactProofCarryover("https://www.example.test/",{...round,id:"officeEmail:0"}),[]);
});

test("distinct PDF pages remain available to subsequent routes", () => {
  assert.notEqual(followUpReadKey("https://example.test/report.pdf#page=2"), followUpReadKey("https://example.test/report.pdf#page=6"));
  assert.equal(followUpReadKey("https://example.test/contact#headquarters"), "https://example.test/contact");
});

test("an original legal document can seed company navigation before the website field is saved", () => {
  const terms = {url:"https://example.test/legal/conditions.pdf",title:"Terms",text:"Example Manufacturing Ltd. sells industrial equipment.",links:[]};
  const news = {url:"https://www.example.test/news",title:"Company news",text:"News",links:["/contact/","/a-propos/","https://directory.test/team"]};
  assert.deepEqual(contactNavigationLinks("Example Manufacturing Ltd.","",[terms,news],true),
    ["https://www.example.test/a-propos/","https://www.example.test/contact/"]);
  assert.deepEqual(contactNavigationLinks("Unrelated Trading Ltd.","",[terms,news],true),[]);
});

test("long registry notices retain a named current manager even without a phone or email", () => {
  const appointment = "Aline Exemple, co-gérante en fonction.";
  const body = "Example SARL. " + "Conditions générales. ".repeat(450) + appointment;
  assert.ok(contactSourceExcerpt(body, "Example SARL").includes(appointment));
});
