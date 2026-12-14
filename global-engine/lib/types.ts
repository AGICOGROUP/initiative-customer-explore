export type Contact = {
  name: string
  title: string
  phone: string
  email: string
  source: string
}

export type Development = {
  date: string
  title: string
  publisher: string
  url: string
}

export type SourceRef = {
  label: string
  url: string
}

export type Company = import("./company-identity").Identity & {
  id: string
  name: string
  country: string
  countryCode: string
  industry: string
  address: string
  sites: string[]
  website: string
  phones: string[]
  emails: string[]
  contacts: Contact[]
  developments: Development[]
  sources: SourceRef[]
  notes: string[]
  completeness: number
}

export type SourceReport = {
  source: string
  ok: boolean
  count: number
  detail: string
}

export type ResolvedQuery = {
  countryZh: string
  countryEn: string
  countryFr: string
  countryCode: string
  industry: string
  terms: string[]
  interpretation: string
}

export type WorkflowNodeState = {
  id: string
  title: string
  kind: "trigger" | "enrichment" | "conditional" | "merge" | "code" | "write"
  status: "pending" | "running" | "done" | "skipped" | "failed"
  detail: string
}

export type DiscoverResponse = {
  resolved: ResolvedQuery
  companies: Company[]
  reports: SourceReport[]
  workflow: WorkflowNodeState[]
  dropped: number
}

export type ExportTask = {
  country: string
  industry: string
  createdAt: string
  companies: Company[]
  reports: SourceReport[]
}
