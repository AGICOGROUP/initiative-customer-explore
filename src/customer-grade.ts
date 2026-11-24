export function customerGrade(dossier: {
  match: string;
  score: number | null;
}) {
  if (dossier.match !== "matched" || dossier.score == null) return "C1";
  if (dossier.score >= 8) return "AA";
  if (dossier.score >= 7) return "A";
  if (dossier.score >= 4) return "B";
  return "C";
}
