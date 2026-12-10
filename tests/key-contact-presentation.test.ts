import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { displayedKeyContacts, dossierPeople, keyContactStatusLabel } from "../src/dossier-presentation";
import { disclosedDossier } from "../src/disclosures";
import { keyContactOutcome } from "../src/key-contacts";
import { researchProgress } from "../src/research-progress";
import type { Dossier } from "../src/domain";

test("card displays two evidenced key contacts with their own channels; legacy and no-result cards remain usable", () => {
  const fixture: {cards: {dossier: Dossier}[]} = JSON.parse(
    readFileSync(new URL("./fixtures/key-contacts-presentation.json", import.meta.url), "utf8"),
  );
  const namesAndChannels = fixture.cards.map(({dossier}) =>
    displayedKeyContacts(disclosedDossier(dossier)).map(person => [
      person.name,
      person.channels.map(c => c.channel),
    ]),
  );
  assert.deepEqual(namesAndChannels, [
    [["Lin Chen", ["+212 555 010 222", "lin@example.test"]], ["Ada Li", ["+212 555 010 111", "ada@example.test"]]],
    [["Ada Li", ["+212 555 010 111", "ada@example.test"]]],
    [["Ava Lin", []]],
    [],
    [["Tia Lee", ["tia@example.test"]]],
    [],
  ]);
});

test("ordinary named contact remains available while an explicit company transfer never counts as a leader direct channel", () => {
  const fixture: {cards: {dossier: Dossier}[]} = JSON.parse(
    readFileSync(new URL("./fixtures/key-contacts-presentation.json", import.meta.url), "utf8"),
  );
  const d = structuredClone(fixture.cards[0].dossier);
  d.contacts.push({ kind: "person", name: "Ordinary Worker", role: "", channel: "ordinary@example.test",
    status: "已核实", sourceUrl: "https://example.test/team" });
  d.keyContacts = keyContactOutcome([], "completed", d);
  assert.ok(dossierPeople(d).some(person => person.channels.length));
  assert.equal(researchProgress([], [{ dossier: d }]).evidence.noDirectContact, 1);
  assert.match(keyContactStatusLabel(d), /已核来源未见/);
  d.contacts.push({ kind: "department", name: "", role: "采购转接", channel: "+212 555 010 333",
    status: "已核实", sourceUrl: "https://example.test/procurement" });
  d.keyContacts = keyContactOutcome([], "timed_out", d);
  assert.equal(d.keyContacts.directStatus, "transfer");
  assert.match(keyContactStatusLabel(d), /企业转接.*专项到时限/);
  assert.equal(researchProgress([], [{ dossier: d }]).evidence.noDirectContact, 1);
});
