import { candidatePriority, candidateReceiptKey, type Candidate } from "../company-queue";
import { admitDisclosures, receiptDisclosures, sameChannel, sameName, type DisclosureCheck } from "../disclosures";
import { reviewUrl } from "./contact-followup";
import type { Dossier, ResearchSubmission } from "../domain";
import type { PublicPage } from "./evidence";

export function retainResearchLeads(
  d: Dossier,
  original: ResearchSubmission | undefined,
  candidate: Candidate,
  pages: ReadonlyMap<string, PublicPage> = new Map(),
  rejected?: (check: DisclosureCheck) => void,
) {
  d.candidateName = candidateReceiptKey(candidate);
  admitDisclosures(d, original ? [...(original.disclosures ?? []), ...receiptDisclosures(d, original, pages, rejected)] : [], pages, rejected);
  const disclosed = d.disclosures ?? [];
  if (original) {
    d.unverifiedContacts = original.contacts.filter(
      (c) =>
        c.channel.trim() &&
        c.sourceUrl.trim() &&
        !disclosed.some(item => ["office", "workPhone", "workEmail"].includes(item.field) &&
          (item.field === "office" || sameName(item.name, c.name)) && sameChannel(item.value, c.channel)) &&
        !d.contacts.some(
          (v) =>
            v.kind === c.kind &&
            v.name.toLowerCase() === c.name.toLowerCase() &&
            v.channel.toLowerCase() === c.channel.toLowerCase(),
        ),
    );
    d.unverifiedPeople = original.people.filter(
      (p) =>
        p.name.trim() &&
        p.sourceUrl.trim() &&
        !disclosed.some(item => (item.field === "person" && !p.role && sameName(item.value, p.name)) ||
          (item.field === "role" && sameName(item.name, p.name) && sameName(item.value, p.role))) &&
        !d.people?.some(
          (v) =>
            v.name === p.name &&
            (!p.role || v.role === p.role),
        ),
    );
    d.unverifiedAddresses = original.addresses.filter(
      (a) =>
        a.address.trim() &&
        a.sourceUrl.trim() &&
        !disclosed.some(item => item.field === "address" && sameName(item.value, a.address)) &&
        !d.addresses.some((v) => v.address === a.address),
    );
  }
  const site = original?.website || candidate.website;
  if (disclosed.some(item => ["website", "brandWebsite"].includes(item.field) &&
    reviewUrl(item.value) === reviewUrl(d.unverifiedWebsite?.url || site)))
    delete d.unverifiedWebsite;
  else if (!d.website && !d.unverifiedWebsite && site)
    d.unverifiedWebsite = {
      url: site,
      sourceUrl: original?.websiteEvidence.sourceUrl || site,
      reason: "发现的域名与目标企业的关系待核实",
    };
  const lead = candidate.lead;
  if (lead && candidatePriority(candidate) && ![...(d.projectSignals ?? []), ...(d.unverifiedProjectSignals ?? [])]
    .some((entry) => reviewUrl(entry.sourceUrl) === reviewUrl(lead.sourceUrl) &&
      (entry.location === lead.location || entry.quote.includes(lead.quote)))) {
    (d.unverifiedProjectSignals ??= []).push({
      stage: lead.kind, sourceUrl: lead.sourceUrl, location: lead.location, quote: lead.quote,
      project: "", scope: "other", equipment: "", buyer: "", eventDate: "", deadline: "",
      nextQuestion: "沿原文编号核实厂址、设备包、采购责任方及当前状态",
      verificationNote: "发现阶段线索尚未独立核实。原文所报动作：" + lead.action,
    });
  }
  return d;
}
