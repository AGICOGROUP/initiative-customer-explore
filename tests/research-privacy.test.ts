import assert from "node:assert/strict";
import { test } from "node:test";
import { protectResearchText } from "../src/research-privacy";
import { callResearchTool } from "../src/research-gateway";

const privateStub = "CPF/MF nº 01010101010; RG nº 51.234.567-X; Residência particular: Travessa Fictícia 999. ";
const business = "Empresa Exemple S.A. confirmou instalação de 3 silos em julho. CNPJ 01.234.567/0001-00; plant address Avenida Industrial 230; capacidade 60 m³/h.";
const example = "https://fictional.example/project";

test("CPF/MF and RG are removed, with the separate project sentence and corporate data intact", () => {
  const cleaned = protectResearchText(privateStub + business);
  assert.doesNotMatch(cleaned, /01010101010|51\.234\.567-X|Travessa Fictícia/);
  assert.ok(cleaned.includes(business));
  assert.equal(protectResearchText("CNPJ 01.234.567/0001-00; CPF/MF nº 01010101010").includes("01.234.567/0001-00"), true);
  assert.equal(protectResearchText("CPF/CNPJ n.º 01010101010; CNPJ/CPF 01234567000100").includes("01234567000100"), true);
  assert.doesNotMatch(protectResearchText("CPF/CNPJ n.º 01010101010; rg n.º 51.234.567-X"), /01010101010|51\.234\.567/);
});

test("search titles, search excerpts, PDF text and unsafe links are filtered before returning", async () => {
  const gateway = {
    search: async () => [{ title: "CPF 123.456.789-09", url: example, excerpt: privateStub + business }],
    read: async () => ({ title: "RG 51.234.567-X", url: example, text: privateStub + business,
      links: [example, "https://fictional.example/check?cpf=123.456.789-09", "https://fictional.example/check?cpf=01010101010"] }),
  };
  const search = await callResearchTool(gateway, "search_public", { query: "concrete project" });
  const source = await callResearchTool(gateway, "read_public", { url: example });
  const result = JSON.stringify([search, source]);
  assert.doesNotMatch(result, /01010101010|51\.234\.567|Travessa Fictícia|123\.456\.789/);
  assert.match(result, /01\.234\.567\/0001-00.*Avenida Industrial 230/);
  await assert.rejects(callResearchTool(gateway, "search_public", { query: "CPF/MF nº 01010101010" }));
});
