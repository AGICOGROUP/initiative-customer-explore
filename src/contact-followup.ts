import type { Candidate } from "./company-queue";
import type { ContactFollowup, Dossier, ResearchSubmission } from "./domain";
import { contactFields, prepareDossier, validateDossier } from "./domain";
import { applyEvidence, type PublicPage } from "./evidence";
import { contactNeedsVerification, dossierPeople } from "./dossier-presentation";
import { disclosedDossier } from "./disclosures";

export function auditContactFields(
  dossier: Dossier,
  first?: ResearchSubmission["fieldReviews"],
  second?: ContactFollowup["fieldReviews"],
): NonNullable<Dossier["fieldAudit"]> {
  const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
  const phone = /^\+?[\d ().–-]{7,24}$/u;
  const people = dossierPeople(dossier);
  const pendingPeople = dossier.unverifiedPeople ?? [];
  const pendingChannels = [
    ...(dossier.unverifiedContacts ?? []),
    ...dossier.contacts.filter(contactNeedsVerification),
  ];
  const individual = people.flatMap((p) => p.channels);
  const hasChannel = (items: Dossier["contacts"], personal: boolean, format: RegExp) =>
    items.some((c) => (c.kind === "person") === personal && format.test(c.channel.trim()));
  const verified = [
    !!dossier.website,
    hasChannel(dossier.contacts.filter((c) => !contactNeedsVerification(c)), false, email),
    !!dossier.addresses.length,
    !!people.length,
    people.some((p) => !!p.role),
    hasChannel(individual, true, email),
    hasChannel(individual, true, phone),
  ];
  const leads = [
    !!dossier.unverifiedWebsite,
    hasChannel(pendingChannels, false, email),
    !!dossier.unverifiedAddresses?.length,
    !!pendingPeople.length,
    pendingPeople.some((p) => !!p.role),
    hasChannel(pendingChannels, true, email),
    hasChannel(pendingChannels, true, phone),
  ];
  const display = disclosedDossier(dossier);
  const displayedPeople = dossierPeople(display);
  const displayChannels = display.contacts.filter(c => c.status.startsWith("来源已披露"));
  const disclosed = [
    !!display.website,
    hasChannel(displayChannels, false, email),
    !!display.addresses.length,
    !!displayedPeople.length,
    displayedPeople.some((p) => !!p.role),
    hasChannel(displayChannels, true, email),
    hasChannel(displayChannels, true, phone),
  ];
  const unreported = { outcome: "未完成" as const, detail: "该轮未回传此字段的核查明细", attempts: [] };
  return contactFields.map((field, i) => {
    const stages = [first && (first[field] ?? unreported), second && (second[field] ?? unreported)];
    const outcomes = stages.map((stage) => stage?.outcome);
    const status = verified[i]
      ? "已核实"
      : disclosed[i] ? "来源已披露"
      : leads[i] || outcomes.includes("找到线索")
        ? "有线索待核实"
        : (outcomes[1] ?? outcomes[0]) === "已查未找到"
          ? "已查未找到"
          : "核查未完成";
    return { field, status, first: stages[0], second: stages[1] };
  });
}

export function reviewUrl(raw: string) {
  try {
    const url = new URL(raw.trim());
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      return "";
    if (!/^#page=\d+$/i.test(url.hash)) url.hash = "";
    return url.href;
  } catch {
    return "";
  }
}

export function companySources(
  submission: ResearchSubmission,
  candidate: Candidate,
) {
  const urls = [
    ...submission.contacts.map((c) => c.sourceUrl),
    ...submission.people.map((p) => p.sourceUrl),
    submission.websiteEvidence.sourceUrl,
    submission.website,
    ...submission.facts.map((f) => f.sourceUrl),
    ...submission.addresses.map((a) => a.sourceUrl),
    ...(submission.disclosures ?? []).map((item) => item.sourceUrl),
    ...(submission.projectSignals ?? []).map((signal) => signal.sourceUrl),
    candidate.website,
    candidate.lead?.sourceUrl ?? "",
    submission.opportunityBasis?.sourceUrl ?? "",
    ...(
      candidate.reason.match(/https?:\/\/[^\s<>"'`\[\]【】。，；、（）]+/giu) ??
      []
    ).map((raw) => {
      let url = raw.replace(/[.,;:!?]+$/, "");
      while (url.endsWith(")") && url.split(")").length > url.split("(").length)
        url = url.slice(0, -1);
      return url;
    }),
  ]
    .map(reviewUrl)
    .filter(Boolean);
  return [...new Set(urls)];
}

export function mergeContactFollowup(
  first: ResearchSubmission,
  verified: Dossier,
  extra: ContactFollowup,
): ResearchSubmission {
  const join = <T>(
    before: T[],
    after: T[],
    key: (item: T) => unknown[],
    replace?: (previous: T, next: T) => boolean,
  ) => {
    const entries = new Map(
      before.map((item) => [JSON.stringify(key(item)), item]),
    );
    for (const item of after) {
      const id = JSON.stringify(key(item));
      const previous = entries.get(id);
      if (previous === undefined || replace?.(previous, item)) entries.set(id, item);
    }
    return [...entries.values()];
  };
  const useWebsite =
    !verified.website &&
    !!reviewUrl(extra.website) &&
    (!first.website ||
      (!!reviewUrl(extra.websiteEvidence.sourceUrl) && !!extra.websiteEvidence.quote.trim()));
  return {
    ...first,
    disclosures: [...(first.disclosures ?? []), ...(extra.disclosures ?? [])],
    sourceReads: [...(first.sourceReads ?? []), ...extra.reviews],
    websiteReceipts: [
      { url: first.website, ...first.websiteEvidence },
      { url: extra.website, ...extra.websiteEvidence },
    ].filter(item => item.url && item.sourceUrl && item.quote),
    website: verified.website || (useWebsite ? extra.website : first.website),
    websiteEvidence: (verified.website && verified.websiteEvidence) ||
      (useWebsite ? extra.websiteEvidence : first.websiteEvidence),
    people: join(
      first.people,
      extra.people.filter((p) => reviewUrl(p.sourceUrl) && p.quote.trim()),
      (p) => [p.name, p.role, p.sourceUrl, p.quote],
    ),
    contacts: join(
      first.contacts,
      extra.contacts.filter((c) => reviewUrl(c.sourceUrl) && c.channel.trim()),
      (c) => [c.kind, c.name, c.channel, c.sourceUrl],
      (previous, next) => contactNeedsVerification(previous) && !contactNeedsVerification(next),
    ),
    facts: join(
      first.facts,
      extra.facts.filter(
        (f) => f.kind === "fact" && reviewUrl(f.sourceUrl) && f.quote.trim(),
      ),
      (f) => [f.category, f.sourceUrl, f.quote, f.claim, f.eventDate],
    ),
    addresses: join(
      first.addresses,
      extra.addresses.filter((a) => reviewUrl(a.sourceUrl) && a.address.trim()),
      (a) => [a.type, a.address, a.sourceUrl],
    ),
    projectSignals: first.projectSignals || extra.projectSignals
      ? join(first.projectSignals ?? [], extra.projectSignals ?? [],
          (item) => [item.projectId || item.project, item.location, item.scope, item.stage, item.sourceUrl, item.quote])
      : undefined,
  };
}

export function reassessFollowup(
  first: Dossier,
  verified: Dossier,
  merged: ResearchSubmission,
  proposal: ContactFollowup["reassessment"] | undefined,
  pages: ReadonlyMap<string, PublicPage>,
) {
  if (
    !proposal ||
    !proposal.assessmentQuotes.length ||
    (proposal.score !== null && !proposal.reasons.some((r) => r.trim()))
  )
    return verified;
  const cited = verified.facts.filter(
    (f) => f.kind === "fact" && proposal.assessmentQuotes.includes(f.quote),
  );
  const newBusinessEvidence = cited.some(
    (f) =>
      f.category !== "主体与地点" &&
      f.category !== "联系渠道" &&
      !first.facts.some(
        (old) =>
          old.kind === "fact" &&
          old.quote === f.quote &&
          old.sourceUrl === f.sourceUrl,
      ),
  );
  if (
    !newBusinessEvidence ||
    !proposal.assessmentQuotes.every((q) => cited.some((f) => f.quote === q))
  )
    return verified;
  const revised = validateDossier(prepareDossier({
    ...merged,
    ...proposal,
    website: verified.website,
    websiteEvidence: verified.websiteEvidence,
    unverifiedWebsite: verified.unverifiedWebsite,
  }));
  return applyEvidence(revised, pages, proposal.assessmentQuotes);
}

export function sourceReviews(
  urls: string[],
  reported: ContactFollowup["reviews"],
  verified: ReadonlySet<string>,
): NonNullable<Dossier["sourceReviews"]> {
  const reports = new Map(reported.map((item) => [reviewUrl(item.url), item]));
  return urls.map((url) => ({
    url,
    outcome: reports.get(url)?.outcome ?? "unchecked",
    detail: reports.get(url)?.detail ?? "子代理未返回此网址的查阅记录",
    checkedByExecutor: verified.has(url),
  }));
}
