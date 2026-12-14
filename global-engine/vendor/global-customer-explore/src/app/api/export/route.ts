import { buildWorkbook } from "@/lib/excel"
import { MAX_RUN_LIMIT } from "@/lib/limits"
import type { Company, ExportTask, SourceReport } from "@/lib/types"
import { NextResponse } from "next/server"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

function asTask(value: unknown): ExportTask | null {
  if (!value || typeof value !== "object") return null
  const row = value as Record<string, unknown>
  const companies = Array.isArray(row.companies) ? (row.companies as Company[]).slice(0, MAX_RUN_LIMIT) : null
  if (!companies || companies.some((company) => !company || typeof company.name !== "string")) return null
  const reports: SourceReport[] = Array.isArray(row.reports)
    ? row.reports.slice(0, 8).map((item) => {
        const report = item as SourceReport
        return {
          source: typeof report?.source === "string" ? report.source : "",
          ok: Boolean(report?.ok),
          count: typeof report?.count === "number" ? report.count : 0,
          detail: typeof report?.detail === "string" ? report.detail : "",
        }
      })
    : []
  return {
    country: typeof row.country === "string" ? row.country.slice(0, 60) : "",
    industry: typeof row.industry === "string" ? row.industry.slice(0, 60) : "",
    createdAt: typeof row.createdAt === "string" ? row.createdAt.slice(0, 40) : "",
    companies,
    reports,
  }
}

export async function POST(request: Request) {
  let body: { task?: unknown }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ message: "请求格式不对。" }, { status: 400 })
  }
  const task = asTask(body.task)
  if (!task || task.companies.length === 0) {
    return NextResponse.json({ message: "还没有可以导出的公司。" }, { status: 400 })
  }
  const file = await buildWorkbook(task)
  const stamp = task.createdAt.slice(0, 10).replace(/[^\d]/g, "") || "export"
  const filename = `环球拓客_${task.country}_${task.industry}_${stamp}.xlsx`.replace(/[\\/:*?"<>|]/g, "")
  return new NextResponse(new Uint8Array(file), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="leads.xlsx"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      "Cache-Control": "no-store",
    },
  })
}
