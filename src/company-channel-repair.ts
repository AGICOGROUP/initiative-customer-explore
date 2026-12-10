import type { Disclosure, Dossier } from "./domain";

export type CompanyChannelRepair = {
  website?: {value: string; sourceUrl: string; quote: string};
  companyEmails?: Disclosure[];
};

// Apply reviewed fields to the live view without rewriting the signed delivery.
export function mergeCompanyChannelRepair(dossier: Dossier, repair?: CompanyChannelRepair): Dossier {
  if (!repair) return dossier;
  const d = {...dossier, disclosures: [...(dossier.disclosures ?? [])]};
  if (!d.website && !d.disclosures.some(item => item.field === "website" && !item.scope) && repair.website) {
    const {value, sourceUrl, quote} = repair.website;
    d.website = value;
    d.websiteEvidence = {sourceUrl, quote};
    d.unverifiedWebsite = undefined;
    d.disclosures.push({field:"website", value, sourceUrl, quote, subject:d.name, name:"",
      purpose:"官网主体已核", date:"", originalRead:true});
  }
  for (const item of repair.companyEmails ?? []) {
    const email = item.value.toLowerCase();
    if (item.field !== "office" || item.subject !== d.name || !item.officialCompanyChannel ||
        d.contacts.some(contact => contact.kind === "person" && contact.channel.toLowerCase() === email) ||
        d.disclosures.some(old => old.value.toLowerCase() === email && (old.officialCompanyChannel || old.field === "workEmail"))) continue;
    d.disclosures.push(item);
  }
  return d;
}
