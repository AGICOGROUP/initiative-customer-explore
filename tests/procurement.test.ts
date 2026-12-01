import assert from "node:assert/strict";
import test from "node:test";
import type { ProjectSignal } from "../src/domain";
import { verifyProjectSignals } from "../src/procurement";

const make = (stage: ProjectSignal["stage"], date: string, id: string, location: string, action: string,
  overrides: Partial<ProjectSignal> = {}): ProjectSignal => ({
  stage, eventDate: date, projectId: id, project: "", location, scope: "whole_plant",
  equipment: "batching plant", buyer: "Example Concrete", deadline: "", nextQuestion: "是否仍有设备包？",
  sourceUrl: `https://example.test/${id}/${stage}/${date}`,
  quote: `${date} Example Concrete ${action} the batching plant at ${location} for ${id}.`,
  ...overrides,
});

function verify(signals: ProjectSignal[], evidence = signals) {
  const dossier: Parameters<typeof verifyProjectSignals>[0] = {
    name: "Example Concrete", aliases: [], match: "matched", projectSignals: signals,
  };
  verifyProjectSignals(dossier, new Map(evidence.map((item) => [item.sourceUrl, { text: item.quote }])), "2026-11-26");
  return dossier;
}

test("same project, site and equipment closure preserves another project at the same site and another plant", () => {
  const old = make("investment", "2026-08-01", "A-102", "North Plot 12", "announces investment for");
  const installed = make("installed", "2026-10-01", "A-102", "North Plot 12", "installed");
  const differentNumber = make("permit", "2026-09-01", "B-108", "North Plot 12", "received a permit for");
  const differentSite = make("investment", "2026-09-20", "A-102", "South Plot 19", "announces investment for");
  const unverified = make("cancelled", "2026-11-01", "B-108", "North Plot 12", "cancelled");
  assert.equal(verify([old, installed]).purchaseAssessment?.score, 3);
  assert.equal(verify([old, installed, differentNumber]).purchaseAssessment?.focus?.projectId, "B-108");
  const result = verify([old, installed, differentNumber, differentSite, unverified],
    [old, installed, differentNumber, differentSite]);
  assert.equal(result.purchaseAssessment?.focus?.location, "South Plot 19");
  assert.equal(result.purchaseAssessment?.category, "project");
  assert.equal(result.unverifiedProjectSignals?.[0].sourceUrl, unverified.sourceUrl);
  assert.equal(result.unverifiedProjectSignals?.[0].verificationNote, "未读到可核对的原文");
});

test("an open request requires an attributable buyer, a still-open explicit date and a response route", () => {
  const notice = make("open", "2026-11-11", "A-102", "North Plot 12", "", {
    deadline: "2026-12-10",
    quote: "2026-11-11 Example Concrete issued a request for quotation for batching plant at North Plot 12 for A-102. Deadline 2026-12-10. Submit bids to procurement@example.test.",
  });
  assert.equal(verify([notice]).purchaseAssessment?.score, 9);
  assert.match(verify([notice]).purchaseAssessment?.focus?.responseRoute ?? "", /procurement@example.test/);
  const footer = { ...notice, quote: notice.quote.replace("Submit bids to procurement@", "General contact: office@") };
  assert.equal(verify([footer]).purchaseAssessment?.category, "project");
  const misplaced = { ...notice, quote: notice.quote.replace("Submit bids to procurement@", "Submit bids. General contact: office@") };
  assert.equal(verify([misplaced]).purchaseAssessment?.category, "project");
  assert.equal(verify([{ ...notice, buyer: "Other Company" }]).purchaseAssessment?.category, "project");
  assert.equal(verify([{ ...notice, deadline: "2026-11-20" }]).purchaseAssessment?.score, 6);
  assert.equal(verify([{ ...notice, deadline: "2026-11-20",
    quote: notice.quote.replace("2026-12-10", "2026-11-20") }]).purchaseAssessment?.score, 2);
  const noSignal = verify([]);
  assert.deepEqual([noSignal.purchaseAssessment?.category, noSignal.purchaseAssessment?.score], ["observation", null]);
});

test("a cancellation from the same scope cannot be promoted to investment", () => {
  const cancelled = make("investment", "2026-10-27", "P-3", "Ankara Plot 4", "", {
    quote: "Example Concrete P-3 Ankara Plot 4 batching plant investment was not approved and project was cancelled 2026-10-27.",
  });
  assert.equal(verify([cancelled]).purchaseAssessment?.category, "observation");
  const separate = make("investment", "2026-10-27", "P-4", "Ankara Plot 8", "announces investment for");
  assert.equal(verify([{ ...separate, quote: cancelled.quote + " " + separate.quote }]).purchaseAssessment?.category, "project");
});

test("an undated manufacturer installation remains an observation", () => {
  const signal = make("installed", "", "", "Ankara Plot 1", "", {
    quote: "Example Concrete Ankara Plot 1 batching plant kurulumunu başarıyla tamamladı.",
  });
  const result = verify([signal]);
  assert.equal(result.purchaseAssessment?.category, "observation");
  assert.equal(result.purchaseAssessment?.score, 3);
  assert.equal(result.purchaseAssessment?.focus?.eventDate, "");
});

test("Portuguese day/month, publication, solicitation and operation permit preserve the project stage", () => {
  const pt = make("open", "2026-03-06", "E-19", "Lote Norte", "", {
    equipment: "central dosadora de concreto", deadline: "2026-12-04",
    quote: "Publicado em 6/3/2026. Example Concrete publicou edital de licitação E-19 para central dosadora de concreto no Lote Norte. Prazo até 4/12/2026. Enviar as propostas pelo Comprasnet.",
  });
  assert.equal(verify([pt]).purchaseAssessment?.category, "open");
  assert.equal(verify([{ ...pt, eventDate: "", sourceDate: "2026-03-06",
    sourceDateQuote: "Publicado em 6/3/2026" }]).projectSignals?.[0].sourceDate, "2026-03-06");
  const permit = { ...pt, stage: "permit" as const, deadline: "",
    quote: "6/3/2026 Example Concrete recebeu renovação da licença de operação E-19 para central dosadora de concreto no Lote Norte." };
  assert.equal(verify([permit]).purchaseAssessment?.category, "observation");
});

test("Alagoas gazette application verifies only its dated notice and keeps regularization observational", () => {
  const sourceUrl = "https://diario.imprensaoficial.al.gov.br/apinova/api/editions/viewPdf/51300#page=4";
  const item = make("permit", "2026-04-14", "990001", "Fazenda East", "", {
    sourceUrl, sourceDate: "2026-04-15", buyer: "Example Concrete", equipment: "central dosadora de concreto",
    quote: "requereu a Licença de Instalação em Fazenda East para central dosadora de concreto",
  });
  const full = "Diário Oficial Estado de Alagoas · 15 de abril de 2026. Other Concrete em West. Protocolo 990000. "
    + "Example Concrete " + item.quote + ". Protocolo 990001. Another Project pending.";
  const check = (entry: ProjectSignal, text: string) => {
    const d: Parameters<typeof verifyProjectSignals>[0] = { name: "Example Concrete", aliases: [], match: "matched", projectSignals: [entry] };
    verifyProjectSignals(d, new Map([[sourceUrl, { text }]]), "2026-11-27");
    return d;
  };
  const accepted = check(item, full);
  assert.equal(accepted.purchaseAssessment?.category, "project");
  assert.equal(accepted.purchaseAssessment?.focus?.evidenceStatus, "installation_application");
  assert.equal(accepted.purchaseAssessment?.focus?.eventDate, "");
  assert.equal(accepted.purchaseAssessment?.focus?.buyer, "");
  assert.equal(check({ ...item, projectId: "990000" }, full).projectSignals?.length, 0);
  const regular = full.replace("requereu a Licença", "requereu a Regularização da Licença");
  const tracked = check({ ...item, quote: "a Regularização da Licença de Instalação em Fazenda East para central dosadora de concreto" }, regular);
  assert.equal(tracked.purchaseAssessment?.category, "observation");
  assert.equal(tracked.purchaseAssessment?.focus?.evidenceStatus, "installation_regularization");
});

test("KAP's signed report header supports a PDF-spaced report date without manufacturing an event date", () => {
  const sourceUrl = "https://www.kap.org.tr/tr/api/file/download/4828328ca17e4f5e01a1c0d586ac18b3";
  const sourceDateQuote = "Rapor   T arihi: 0 9 .11.2026";
  const item = make("investment", "", "", "İzmir", "", { sourceUrl, sourceDateQuote,
    sourceDate: "2026-11-09", entityQuote: "Example Concrete", quote: "İzmir plans to build a batching plant." });
  const dossier: Parameters<typeof verifyProjectSignals>[0] = {
    name: "Example Concrete", aliases: [], match: "matched", projectSignals: [item],
  };
  verifyProjectSignals(dossier, new Map([[sourceUrl, {
    url: sourceUrl, text: `Example Concrete · KAP funding report · ${sourceDateQuote}. ${item.quote}`,
  }]]), "2026-11-27");
  assert.equal(dossier.purchaseAssessment?.score, 5);
  assert.equal(dossier.purchaseAssessment?.focus?.eventDate, "");
  assert.equal(dossier.purchaseAssessment?.focus?.sourceDate, "2026-11-09");
});

test("MPCB ties permit evidence to the recipient, site and exact columns; later operation is not a new purchase", () => {
  const base = "https://www.ecmpcb.in/cms/70";
  const company = "Example Concrete";
  const header = "Sr. No UAN No. Application Type Application Date GrantDate / RefusedDate Name Address";
  const equipment = "Ready Mix Concrete Batching Plant (60 cum/hr)";
  const record = (status: string, id: string, plant: string, date: string, eventDate: string) => {
    const name = `${plant} - Lower Reservoir`;
    const projectId = "MPCB-CONSENT-" + id;
    const sourceUrl = base + "?per_page=" + id;
    const fields = [projectId, status, "10-07-2026", date, name, company];
    const item = make("permit", eventDate, projectId, "Lower Reservoir", "", {
      buyer: "", equipment: plant, quote: fields.join(" | "), sourceUrl,
    });
    return { item, page: { text: header + " " + fields.join(" ") } };
  };
  const original = record("Establish", "12", equipment, "16-07-2026", "2026-07-16");
  const successor = record("Operate", "26", equipment, "01-09-2026", "2026-09-01");
  const otherCapacity = record("Establish", "48", equipment.replace("60", "30"), "17-07-2026", "2026-07-17");
  const check = (records: typeof original[]) => {
    const dossier: Parameters<typeof verifyProjectSignals>[0] = { name: company, aliases: [], match: "matched",
      projectSignals: records.map(({ item }) => ({ ...item })) };
    verifyProjectSignals(dossier, new Map(records.map(({ item, page }) => [item.sourceUrl, page])), "2026-11-26");
    return dossier;
  };
  assert.equal(check([original, successor]).purchaseAssessment?.category, "observation");
  assert.equal(check([original, successor]).purchaseAssessment?.focus?.evidenceStatus, "operation_consent");
  assert.equal(check([original, successor, otherCapacity]).purchaseAssessment?.focus?.projectId, otherCapacity.item.projectId);
  const adjacent = { ...original, page: { text: original.page.text.replace(company, "Unrelated Operator")
    + " " + successor.page.text } };
  assert.equal(check([adjacent]).projectSignals?.length, 0);
});

test("issuer's disclosed commissioning is observational and cannot be attributed to another site or issuer", () => {
  const url = "https://nsearchives.nseindia.com/corporate/EX-1.pdf";
  const quote = "the Company has commenced commercial operations at its first batching plant at North Plot with effect from September 25, 2026.";
  const text = "National Stock Exchange of India Limited Disclosure under Regulation 30. Dear Sir / Madam, "
    + "We wish to inform you that, Example Concrete (“the Company”) has started a new business. " + quote
    + " Yours faithfully, For & on behalf of Example Concrete Raj Singh Company Secretary";
  const item = make("installed", "2026-09-25", "", "North Plot", "", { sourceUrl: url, quote });
  for (const [sourceText, location, expected] of [
    [text, "North Plot", 3],
    [text, "South Plot", null],
    [text.replace("For & on behalf of Example Concrete", "For & on behalf of Third Party"), "North Plot", null],
  ] as const) {
    const dossier: Parameters<typeof verifyProjectSignals>[0] = {
      name: "Example Concrete", aliases: [], match: "matched", projectSignals: [{ ...item, location }],
    };
    verifyProjectSignals(dossier, new Map([[url, { text: sourceText }]]), "2026-11-26");
    assert.equal(dossier.purchaseAssessment?.category, "observation");
    assert.equal(dossier.purchaseAssessment?.score, expected);
  }
});
