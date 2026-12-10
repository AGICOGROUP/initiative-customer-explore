export function customerGrade(dossier: {
  match: string;
  score: number | null;
  projectRating?: { grade: string };
  enterpriseRating?: { grade: string };
  discoveryResult?: unknown;
}) {
  if (dossier.enterpriseRating) return dossier.enterpriseRating.grade;
  if (dossier.discoveryResult) return "未评级";
  if (dossier.projectRating) return dossier.projectRating.grade;
  if (dossier.match !== "matched" || dossier.score == null) return "C1";
  if (dossier.score >= 8) return "AA";
  if (dossier.score >= 7) return "A";
  if (dossier.score >= 4) return "B";
  return "C";
}
