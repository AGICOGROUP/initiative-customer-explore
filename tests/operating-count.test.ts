import assert from "node:assert/strict";
import { test } from "node:test";
import type { Candidate } from "../src/company-queue";
import { countConfirmedTargetDossiers } from "../src/company-identity";
import { discoveryDossier } from "../src/company-discovery";
import { inputSchema, type Dossier } from "../src/domain";
import { operatingQualification } from "../src/operating-sites";

const name = "Công ty Cổ phần Vật liệu Thiên Sơn";
const operatingCompany = "Công ty CP Vật liệu Thiên Sơn";
const plant = "Nhà máy Xi măng Cầu Mây";
const url = "https://public-source.example/industrial-report";
const asOf = new Date("2026-12-08T00:00:00Z");
const candidate: Candidate = { name, location: "phường Cầu Mây，tỉnh Mẫu", website: "", reason: "",
  discoveryRecord: { legalName: name, registry: "", registrationId: "",
    evidence: [{ sourceUrl: url, quote: name, basis: "original", supports: "identity" }] } };
const dossier: Dossier = { ...discoveryDossier(inputSchema.parse({country: "Fixture", product: "cement"}), candidate,
  name, false), researchStatus: "两轮完成" };
const original = "Trong 7 tháng đầu năm 2026, " + plant + " sản xuất hơn 718 nghìn tấn clinker";
const ownership = plant + " thuộc " + operatingCompany;
const fact = (quote: string): Dossier["facts"][number] => ({ kind:"fact", category:"相关业务活跃",
  claim:"Production in a specific period", quote, sourceUrl:url, eventDate:"2026-07" });
const page = (text: string) => new Map([[url, {url, title:"Industrial production", text, links:[]}]]);

test("verified actual production and the preceding plant operator record recover the fit but require two completed rounds to count", () => {
  const recovered = operatingQualification(candidate, dossier, page(ownership + ". " + original + "."),
    true, asOf, [fact(original)]);
  assert.equal(recovered.recovered,true);
  assert.equal(recovered.proof?.site,plant);
  assert.equal(recovered.proof?.operatorQuote,ownership + ".");
  const finalized: Dossier = {...dossier,match:"matched", discoveryResult:{...dossier.discoveryResult!,
    status:"source-supported",operatingStatus:"operating",facilities:recovered.facilities}};
  assert.equal(countConfirmedTargetDossiers([finalized],true),1);
  assert.equal(countConfirmedTargetDossiers([{...finalized,researchStatus:"二轮未完成"}],true),0);
});

test("no operation is inferred from a report summary, a permit, capacity, a different facility or another legal entity", () => {
  const builder = (text: string, quote: string = original) => operatingQualification(candidate, dossier,
    text ? page(text) : new Map(), true, asOf, [fact(quote)]);
  assert.equal(builder("").recovered,false);
  assert.equal(builder(ownership + ". " + plant + " dự kiến sản xuất 718 nghìn tấn clinker.",
    plant + " dự kiến sản xuất 718 nghìn tấn clinker").recovered,false);
  assert.equal(builder(ownership.replace(plant,"Nhà máy Xi măng Cầu Bến") + ". " + original + ".").recovered,false);
  assert.equal(builder(ownership.replace(operatingCompany,"Công ty CP Vật liệu Thiên Sơn 2") + ". " + original + ".").recovered,false);
  assert.equal(builder("Giấy phép môi trường cho " + operatingCompany + ". " + original + ".").recovered,false);
  assert.equal(builder(original + ". " + ownership + ".").recovered,false,
    "a subsequent unrelated record cannot act as the production quote's preceding context");
  assert.equal(operatingQualification(candidate,{...dossier,
    gaps:[{category:"主体与地点", status:"信息冲突", detail:"Conflicting legal operator", attempts:[url]}]},
    page(ownership + ". " + original + "."),true,asOf,[fact(original)]).recovered,false);
  assert.equal(operatingQualification(candidate,dossier,page(ownership + ". " + original + "."),
    false,asOf,[fact(original)]).recovered,false,"other scoped eligibility checks remain required");
});

test("current Vietnamese operation beginning with đ remains tied to its dated plant and operator", () => {
  function matches(description: string) {
    const quote = `Tháng 7 năm 2026, ${plant} ${description} dây chuyền xi măng`;
    return operatingQualification(candidate,dossier,page(ownership+". "+quote+"."),
      true,asOf,[{...fact(quote),eventDate:"2026-07"}]).recovered;
  }
  assert.equal(matches("đang vận hành"), true);
  assert.equal(matches("chưa vận hành"), false);
  assert.equal(matches("dự kiến vận hành"), false);
});

test("a nearer same-plant operator, an original historical date, and subsequent cessation each invalidate current operation", () => {
  const newerOperator = ownership.replace(operatingCompany, "Công ty CP Vật liệu Phù Nam");
  const old = original.replace("2026", "2022");
  const closed = "Tháng 11 năm 2026, " + plant + " đã ngừng sản xuất.";
  const controls = [
    [ownership + ".\n\n" + newerOperator + ". " + original, original, "operator_conflict"],
    [ownership + ". " + old, old, "production_date_conflict"],
    [ownership + ". " + original + ".\n\n" + closed, original, "shutdown"],
  ] as const;
  for (const [text, quote, issue] of controls) {
    const result = operatingQualification(candidate, dossier, page(text), true, asOf, [fact(quote)]);
    assert.equal(result.recovered, false);
    assert.equal(result.operating.length, 0);
    assert.equal(result.facilities[0]?.statusReason, issue);
  }
  const oldClosure = closed.replace("11 năm 2026", "1 năm 2026");
  const futureClosure = closed.replace("đã ngừng", "dự kiến ngừng");
  const neighboring = closed.replace("Cầu Mây", "Cầu Mây II");
  for (const record of [oldClosure, futureClosure, neighboring]) {
    assert.equal(operatingQualification(candidate, dossier, page(ownership + ". " + original + ".\n\n" + record),
      true, asOf, [fact(original)]).recovered, true);
  }
});
