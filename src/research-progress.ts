import type { Dossier } from "./domain";
import { contactNeedsVerification, displayedKeyContacts } from "./dossier-presentation";
import { disclosedDossier, sameName, sameChannel } from "./disclosures";
import { countConfirmedTargetDossiers, countTargetDossiers, uniqueEligibleDossiers } from "./company-identity";

type Event = {
  kind: string;
  message?: string;
  payload?: unknown;
};

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}

export function researchProgress(
  events: Event[],
  cards: { dossier: Dossier }[],
) {
  const first = new Set<string>();
  const second = new Set<string>();
  const interrupted = new Map<string, string>();
  const saved = new Set<string>();
  const excluded = new Set<string>();
  let discovered: number | null = null;
  let discoveryFailures = 0;
  let pro = false;
  let contactScope = false;
  let targetRequiresTwoRounds: boolean | undefined;
  let confirmed = 0;
  const investigationFailures = new Set<string>();
  for (const event of events) {
    const payload = object(event.payload);
    const name = typeof payload.company === "string" ? payload.company : "";
    const company = typeof payload.candidateKey === "string" ? payload.candidateKey : name;
    if (event.kind === "workflow_selected" && payload.workflow === "customer-explore-pro") {
      pro = true;
    } else if (event.kind === "target_progress" && typeof payload.requireTwoRounds === "boolean" &&
        typeof payload.confirmed === "number") {
      targetRequiresTwoRounds = payload.requireTwoRounds;
      confirmed = payload.confirmed;
    } else if (event.kind === "contact_scope") {
      contactScope = true;
      if (typeof payload.count === "number") discovered = payload.count;
    } else if (event.kind === "discovery") {
      if (typeof payload.count === "number") discovered = payload.count;
      if (typeof payload.failedBatches === "number")
        discoveryFailures = payload.failedBatches;
    } else if (event.kind === "customer_error") {
      investigationFailures.add(event.message ?? "");
    } else if (
      event.kind === "customer" &&
      typeof payload.companyId === "string"
    ) {
      saved.add(payload.companyId);
    } else if (
      event.kind === "excluded" &&
      typeof payload.candidateName === "string"
    ) {
      const key = typeof payload.candidateKey === "string" ? payload.candidateKey : payload.candidateName;
      first.add(key);
      excluded.add(key);
    } else if (company && event.kind === "first_round_submitted") {
      first.add(company);
    } else if (company && event.kind === "source_review") {
      // Legacy workers only logged the second round. Reaching it implies
      // that the first submission was accepted.
      first.add(company);
      second.add(company);
      interrupted.delete(company);
    } else if (company && event.kind === "source_review_error") {
      first.add(company);
      if (!second.has(company)) {
        const error = object(payload.data).error;
        interrupted.set(
          company,
          typeof error === "string" ? error.slice(0, 260) : "二次核查未完成",
        );
      }
    }
  }
  const dossiers = cards.map(({ dossier }) => dossier);
  const eligible = targetRequiresTwoRounds === undefined ? countTargetDossiers(dossiers)
    : dossiers.length ? countConfirmedTargetDossiers(dossiers, targetRequiresTwoRounds) : confirmed;
  const excludedInDossiers = dossiers.filter(d => d.match === "excluded").length;
  const display = dossiers.map(disclosedDossier);
  const hasDirect = (d: Dossier) => displayedKeyContacts(d).some(person => person.channels.length > 0);
  const independentlyVerified = (d: Dossier) => displayedKeyContacts(d).some(person =>
    person.channels.some(channel => d.contacts.some(raw => raw.kind === "person" && !contactNeedsVerification(raw) &&
      raw.sourceUrl === channel.sourceUrl && sameName(raw.name, person.name) && sameChannel(raw.channel, channel.channel))));
  return {
    discovered,
    saved: dossiers.length || saved.size,
    eligible,
    excludedInDossiers,
    duplicatesInDossiers: dossiers.length - excludedInDossiers - uniqueEligibleDossiers(dossiers).length,
    workflow: pro ? "customer-explore-pro" as const : undefined,
    companyList: !pro && !contactScope && !first.size && dossiers.some(d => d.discoveryResult),
    matched: dossiers.filter(d => d.match === "matched").length,
    firstSubmitted: first.size || null,
    secondCompleted: first.size ? second.size : null,
    excludedAfterFirst: excluded.size,
    secondInterrupted: [...interrupted].map(([company, reason]) => ({
      company,
      reason,
    })),
    discoveryFailures,
    investigationFailures: investigationFailures.size,
    evidence: {
      dossiersWithGaps: dossiers.filter(
        (d) => d.depth === "incomplete" || d.gaps.length > 0 ||
          d.fieldAudit?.some((item) => !["已核实", "来源已披露"].includes(item.status)),
      ).length,
      pendingMatch: dossiers.filter((d) => d.match === "pending").length,
      websiteMissing: display.filter(d => !d.website).length,
      websiteIndependentlyVerified: dossiers.filter(d => !!d.website).length,
      noDirectContact: display.filter(d => !hasDirect(d)).length,
      noVerifiedDirectContact: dossiers.filter(d => !independentlyVerified(d)).length,
    },
  };
}
