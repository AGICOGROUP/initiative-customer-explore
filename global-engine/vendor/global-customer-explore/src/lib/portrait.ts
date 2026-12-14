export function companyPortrait(company: { developments: { date: string; title: string }[]; notes: string[] }): string {
  const tagged = company.notes.find((note) => note.startsWith("企业画像："))?.replace(/^企业画像：/, "")
  const news = company.developments.slice(0, 2).map((item) => [item.date, item.title].filter(Boolean).join(" "))
  return [tagged, ...news].filter(Boolean).join("；")
}
