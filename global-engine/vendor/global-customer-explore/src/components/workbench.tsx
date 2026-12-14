"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Progress, ProgressLabel, ProgressValue } from "@/components/ui/progress"
import { Separator } from "@/components/ui/separator"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { companyPortrait } from "@/lib/portrait"
import { needsContactFill } from "@/lib/contacts"
import { MAX_RUN_LIMIT, MIN_RUN_LIMIT, PRESET_LIMITS } from "@/lib/limits"
import { matchesLeadQuery } from "@/lib/search"
import { resultSummary } from "@/lib/summary"
import { isSourceDocument, officialWebsite, sourceHost } from "@/lib/site"
import type { Company, DiscoverResponse, ExportTask, SourceReport, WorkflowNodeState } from "@/lib/types"
import { industryBaseDetail, industryBaseTitle } from "@/data/industries"
import { idleWorkflow } from "@/lib/workflow/graph"

function listedSources(company: Company): { label: string; url: string }[] {
  const items = company.sources.map((source) => ({
    label: source.label || sourceHost(source.url) || "来源",
    url: source.url,
  }))
  if (company.website && isSourceDocument(company.website)) {
    const bare = company.website.split("#")[0]
    if (!items.some((item) => item.url.split("#")[0] === bare)) {
      items.push({ label: sourceHost(company.website) || "信息来源", url: company.website })
    }
  }
  return items
}

function safeHref(raw: string): string {
  try {
    const url = new URL(raw)
    if (url.protocol !== "http:" && url.protocol !== "https:") return ""
    if (url.username || url.password) return ""
    return url.toString()
  } catch {
    return ""
  }
}

const EXAMPLES = [
  { country: "摩洛哥", industry: "水泥厂" },
  { country: "越南", industry: "纺织" },
  { country: "德国", industry: "机械" },
]

type Phase = "idle" | "discovering" | "enriching" | "filling" | "done" | "error"
type Row = Company & { phase: "basic" | "enriching" | "ready" }

type HistoryItem = {
  id: string
  country: string
  industry: string
  createdAt: string
  elapsedMs: number
  companies: Company[]
  reports: SourceReport[]
  interpretation: string
}

function formatElapsed(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return ""
  if (ms < 1000) return `${Math.round(ms)} 毫秒`
  return `${(ms / 1000).toFixed(1)} 秒`
}

const HISTORY_KEY = "huanqiu-tuoke-tasks"

function stripPhase(row: Row): Company {
  const company: Company = {
    id: row.id,
    name: row.name,
    country: row.country,
    countryCode: row.countryCode,
    industry: row.industry,
    address: row.address,
    sites: row.sites,
    website: row.website,
    phones: row.phones,
    emails: row.emails,
    contacts: row.contacts,
    developments: row.developments,
    sources: row.sources,
    notes: row.notes,
    completeness: row.completeness,
  }
  return company
}

function shanghaiStamp(date = new Date()): string {
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date)
  return `${parts} CST`
}

function readHistory(): HistoryItem[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as HistoryItem[]
    return Array.isArray(parsed) ? parsed.slice(0, 6) : []
  } catch {
    return []
  }
}

export function Workbench() {
  const [country, setCountry] = useState("摩洛哥")
  const [industry, setIndustry] = useState("水泥厂")
  const [limit, setLimit] = useState<number>(PRESET_LIMITS[0])
  const [customLimit, setCustomLimit] = useState("")
  const [phase, setPhase] = useState<Phase>("idle")
  const [rows, setRows] = useState<Row[]>([])
  const rowsRef = useRef<Row[]>([])
  const [reports, setReports] = useState<SourceReport[]>([])
  const [interpretation, setInterpretation] = useState("")
  const [error, setError] = useState("")
  const [status, setStatus] = useState("填写一个国家或地区，再填一个企业领域。")
  const [doneCount, setDoneCount] = useState(0)
  const [selectedId, setSelectedId] = useState("")
  const [history, setHistory] = useState<HistoryItem[]>([])
  const [workflow, setWorkflow] = useState<WorkflowNodeState[]>(idleWorkflow)
  const [createdAt, setCreatedAt] = useState("")
  const [exporting, setExporting] = useState(false)
  const [filling, setFilling] = useState(false)
  const [fillTotal, setFillTotal] = useState(0)
  const [query, setQuery] = useState("")
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    setHistory(readHistory())
  }, [])

  const visible = useMemo(() => rows.filter((row) => matchesLeadQuery(row, query)), [rows, query])
  const selected = visible.find((row) => row.id === selectedId) || null

  useEffect(() => {
    if (!selectedId) return
    document.getElementById("company-detail")?.scrollIntoView({ behavior: "smooth", block: "start" })
  }, [selectedId])
  const readyCount = rows.filter((row) => row.phase === "ready").length
  const progress = rows.length ? Math.round((doneCount / rows.length) * 100) : 0

  const summary = useMemo(() => resultSummary(rows), [rows])

  function remember(item: HistoryItem) {
    const next = [item, ...readHistory().filter((saved) => saved.id !== item.id)].slice(0, 6)
    setHistory(next)
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(next))
    } catch {
      // The workbook is still available in this session when storage is full.
    }
  }

  function clearHistory() {
    abortRef.current?.abort()
    try {
      localStorage.removeItem(HISTORY_KEY)
    } catch {
      // The list below still clears when storage is blocked.
    }
    setHistory([])
    setQuery("")
    setRows([])
    setReports([])
    setInterpretation("")
    setSelectedId("")
    setDoneCount(0)
    setError("")
    setCreatedAt("")
    setPhase("idle")
    setWorkflow(idleWorkflow())
    setStatus("记录已清空。国家和行业还留着，可以直接再跑一轮看耗时。")
  }

  async function start() {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const startedAt = performance.now()
    setPhase("discovering")
    setError("")
    setQuery("")
    setRows([])
    setReports([])
    setSelectedId("")
    setDoneCount(0)
    setCreatedAt(shanghaiStamp())
    const firstWave = new Set(["trigger", "find-registry", "find-wiki", "find-map", "find-gem"])
    setWorkflow(
      idleWorkflow().map((node) =>
        firstWave.has(node.id)
          ? { ...node, status: "running", detail: "这一步正在跑" }
          : {
              ...node,
              status: "pending",
              detail:
                node.id === "exhaust"
                  ? "等合并完成后再开始。连续 3 轮没有新增公司或厂址才结束"
                  :                 node.id === "news-leads"
                  ? "等前面的搜索汇出新闻标题后再开始"
                  : node.id === "screen"
                    ? "等名单合并后再用模型甄别"
                    : node.detail,
            },
      ),
    )
    setStatus("先深入搜索，这一步要几分钟。数量确定之前不会补全电话、邮箱和联系人。")
    try {
      const response = await fetch("/api/discover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ country, industry, limit }),
        signal: controller.signal,
      })
      if (!response.ok || !response.body) {
        const failed = (await response.json().catch(() => null)) as { message?: string } | null
        setError(failed?.message || "这次挖掘没有完成。")
        setPhase("error")
        setStatus("挖掘中断。")
        return
      }
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ""
      let payload: DiscoverResponse | null = null
      while (true) {
        const chunk = await reader.read()
        if (chunk.done) break
        buffer += decoder.decode(chunk.value, { stream: true })
        const lines = buffer.split("\n")
        buffer = lines.pop() || ""
        for (const line of lines) {
          if (!line.trim()) continue
          const event = JSON.parse(line) as {
            type?: string
            message?: string
            result?: DiscoverResponse
          }
          if (event.type === "progress" && event.message) setStatus(event.message)
          if (event.type === "error") {
            setError(event.message || "这次挖掘没有完成。")
            setPhase("error")
            setStatus("挖掘中断。")
            return
          }
          if (event.type === "result" && event.result) payload = event.result
        }
      }
      if (!payload) {
        setError("深入搜索没有返回名单。")
        setPhase("error")
        setStatus("挖掘中断。")
        return
      }
      setInterpretation(payload.resolved.interpretation)
      setReports(payload.reports)
      setWorkflow(payload.workflow?.length ? payload.workflow : idleWorkflow())
      const seeded = payload.companies.map((company) => ({ ...company, phase: "basic" as const }))
      rowsRef.current = seeded
      setRows(seeded)
      if (seeded.length === 0) {
        setPhase("done")
        setStatus(`公开来源里没有对上这组条件的公司。这一轮用时 ${formatElapsed(performance.now() - startedAt)}。`)
        return
      }
      setPhase("enriching")
      setWorkflow((nodes) =>
        nodes.map((node) =>
          node.id === "linkedin" ? { ...node, status: "running", detail: `正在必查 ${seeded.length} 家的领英公开页` } : node.id === "enrich" ? { ...node, status: "running", detail: `正在逐家背调 ${seeded.length} 家` } : node,
        ),
      )
      setStatus(`搜索结束，确认 ${seeded.length} 家。现在逐家补公司电话、关键联系人和领英公开页，并写企业画像。`)
      let cursor = 0
      let finished = 0
      const worker = async () => {
        while (cursor < seeded.length) {
          if (controller.signal.aborted) return
          const index = cursor
          cursor += 1
          const current = seeded[index]
          setRows((prev) => {
            const next = prev.map((row) => (row.id === current.id ? { ...row, phase: "enriching" as const } : row))
            rowsRef.current = next
            return next
          })
          try {
            const enrichedResponse = await fetch("/api/enrich", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ company: current }),
              signal: controller.signal,
            })
            const enrichedPayload = (await enrichedResponse.json()) as { company?: Company }
            const company = enrichedPayload.company || current
            setRows((prev) => {
              const next = prev.map((row) => (row.id === current.id ? { ...company, phase: "ready" as const } : row))
              rowsRef.current = next
              return next
            })
          } catch (workerError) {
            if (controller.signal.aborted) return
            setRows((prev) => {
              const next = prev.map((row) =>
                row.id === current.id ? { ...row, phase: "ready" as const, notes: [...row.notes, "补全中断"] } : row,
              )
              rowsRef.current = next
              return next
            })
            console.error(workerError)
          }
          finished += 1
          setDoneCount(finished)
        }
      }
      await Promise.all([worker(), worker(), worker(), worker()])
      if (controller.signal.aborted) return
      setWorkflow((nodes) =>
        nodes.map((node) => {
          if (node.id === "linkedin") return { ...node, status: "done", detail: `已查 ${seeded.length} 家的领英公开页` }
          if (node.id === "enrich") return { ...node, status: "done", detail: `逐家背调跑完 ${seeded.length} 家` }
          if (node.id === "score") return { ...node, status: "done", detail: "已按电话、邮箱、联系人和动态记分" }
          if (node.id === "write") return { ...node, status: "done", detail: "结果已写入表格，可以导出 Excel" }
          return node
        }),
      )
      const readyRows = rowsRef.current.filter((row) => needsContactFill(row))
      if (readyRows.length === 0) {
        setWorkflow((nodes) => nodes.map((node) => (node.id === "contacts" ? { ...node, status: "skipped", detail: "名单里的公司都已有联系方式" } : node)))
      } else {
        setWorkflow((nodes) => nodes.map((node) => (node.id === "contacts" ? { ...node, status: "running", detail: `正在补齐 ${readyRows.length} 家` } : node)))
        setPhase("filling")
        setFilling(true)
        setDoneCount(0)
        setFillTotal(readyRows.length)
        await fillTargets(readyRows, controller.signal)
        if (controller.signal.aborted) return
        setFilling(false)
        setWorkflow((nodes) => nodes.map((node) => (node.id === "contacts" ? { ...node, status: "done", detail: `已补齐 ${readyRows.length} 家缺少联系人的公司` } : node)))
      }
      setRows((current) => {
        const elapsedMs = Math.round(performance.now() - startedAt)
        const item: HistoryItem = {
          id: `${Date.now()}`,
          country: payload.resolved.countryZh || country,
          industry: payload.resolved.industry || industry,
          createdAt: shanghaiStamp(),
          elapsedMs,
          companies: current.map((row) => stripPhase(row)),
          reports: payload.reports,
          interpretation: payload.resolved.interpretation,
        }
        remember(item)
        return current
      })
      const elapsedMs = Math.round(performance.now() - startedAt)
      setPhase("done")
      setStatus(`这一轮用时 ${formatElapsed(elapsedMs)}。空白字段表示公开页面上没找到，表里不会编造。`)
    } catch (startError) {
      if (controller.signal.aborted) return
      setError(startError instanceof Error ? "网络中断了，已获得的结果仍可导出。" : "挖掘没有完成。")
      setPhase("error")
    }
  }

  function stop() {
    abortRef.current?.abort()
    if (rows.length === 0) {
      setPhase("idle")
      setWorkflow(idleWorkflow())
      setStatus("已停止。名单还没确定，这一轮不会留下半成品，也不会开始补全。")
      return
    }
    setPhase("done")
    setStatus("已停止。已经找到的公司可以导出。")
  }

  function openHistory(item: HistoryItem) {
    abortRef.current?.abort()
    setCountry(item.country)
    setIndustry(item.industry)
    const opened = item.companies.map((company) => ({ ...company, phase: "ready" as const }))
    rowsRef.current = opened
    setRows(opened)
    setReports(item.reports || [])
    setInterpretation(item.interpretation || "")
    setCreatedAt(item.createdAt)
    setDoneCount(item.companies.length)
    setQuery("")
    setSelectedId("")
    setError("")
    setPhase("done")
    setStatus(
      item.elapsedMs
        ? `这是保存在这台浏览器里的上一轮结果，当时用时 ${formatElapsed(item.elapsedMs)}。`
        : "这是保存在这台浏览器里的上一轮结果。",
    )
  }

  async function fillTargets(targets: Row[], signal?: AbortSignal) {
    let cursor = 0
    let finished = 0
    const worker = async () => {
      while (cursor < targets.length) {
        if (signal?.aborted) return
        const index = cursor
        cursor += 1
        const current = targets[index]
        try {
          const response = await fetch("/api/contacts", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ company: stripPhase(current) }),
            signal,
          })
          const payload = (await response.json()) as { company?: Company }
          const company = payload.company || stripPhase(current)
          setRows((prev) => {
            const next = prev.map((row) => (row.id === current.id ? { ...company, phase: "ready" as const } : row))
            rowsRef.current = next
            return next
          })
        } catch (fillError) {
          if (signal?.aborted) return
          console.error(fillError)
        }
        finished += 1
        setDoneCount(finished)
        setStatus(`正在补齐联系人 ${finished} / ${targets.length}。`)
      }
    }
    await Promise.all([worker(), worker()])
  }

  async function fillMissing() {
    const targets = rows.filter((row) => row.phase === "ready" && needsContactFill(row))
    if (!targets.length || filling) return
    setFilling(true)
    setPhase("filling")
    setDoneCount(0)
    setFillTotal(targets.length)
    setWorkflow((nodes) => nodes.map((node) => (node.id === "contacts" ? { ...node, status: "running", detail: `正在补齐 ${targets.length} 家` } : node)))
    setStatus(`开始补齐 ${targets.length} 家缺少联系人或联系方式的公司。直连优先，只有总机或公共邮箱时会注明。`)
    await fillTargets(targets)
    setWorkflow((nodes) => nodes.map((node) => (node.id === "contacts" ? { ...node, status: "done", detail: `已补齐 ${targets.length} 家缺少联系人的公司` } : node)))
    setRows((current) => {
      const item: HistoryItem = {
        id: `${Date.now()}`,
        country,
        industry,
        createdAt,
        elapsedMs: 0,
        companies: current.map((row) => stripPhase(row)),
        reports,
        interpretation,
      }
      remember(item)
      return current
    })
    setPhase("done")
    setFilling(false)
    setStatus("联系人补齐结束。仍为空的，是公开网页里没有找到可联系的电话或邮箱。")
  }

  async function download() {
    const companies = rows.map((row) => stripPhase(row))
    if (!companies.length) return
    setExporting(true)
    try {
      const task: ExportTask = {
        country,
        industry,
        createdAt,
        companies,
        reports,
      }
      const response = await fetch("/api/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ task }),
      })
      if (!response.ok) {
        setError("表格没有生成。")
        return
      }
      const blob = await response.blob()
      const url = URL.createObjectURL(blob)
      const link = document.createElement("a")
      link.href = url
      link.download = `环球拓客_${country}_${industry}.xlsx`
      link.click()
      URL.revokeObjectURL(url)
      setStatus("Excel 已开始下载。表格含公司名录、联系人、企业动态和任务摘要。")
    } finally {
      setExporting(false)
    }
  }

  const running = phase === "discovering" || phase === "enriching" || phase === "filling"
  const typedLimit = customLimit === "" ? null : Number(customLimit)
  const customInvalid = typedLimit !== null && (!Number.isInteger(typedLimit) || typedLimit < MIN_RUN_LIMIT || typedLimit > MAX_RUN_LIMIT)

  return (
    <div className="min-h-screen">
      <header className="flex min-h-[98px] items-center gap-3 border-b border-[oklch(0.34_0.03_160)] bg-[oklch(0.27_0.035_160)] px-4 text-[oklch(0.96_0.012_90)] sm:px-6">
        <div className="grid size-10 place-items-center rounded-md bg-[oklch(0.68_0.13_52)] text-lg font-semibold text-[oklch(0.24_0.04_50)]">
          拓
        </div>
        <div>
          <p className="font-[family-name:var(--font-fraunces)] text-[11px] tracking-[0.24em] text-[oklch(0.8_0.045_75)]">
            HUANQIU TUOKE
          </p>
          <h1 className="text-lg leading-none font-semibold">环球拓客</h1>
        </div>
        <p className="ml-auto hidden max-w-md text-right text-xs leading-5 text-[oklch(0.82_0.02_90)] md:block">
          一次手动触发。先并行找公司，合并后再判定，然后每家单独补全
        </p>
      </header>

      <div className="grid lg:grid-cols-[340px_minmax(0,1fr)]">
        <aside className="border-b bg-card px-4 py-5 lg:min-h-[calc(100vh-98px)] lg:border-r lg:border-b-0 lg:px-5">
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault()
              void start()
            }}
          >
            <div className="space-y-1.5">
              <label htmlFor="country" className="text-sm font-medium">
                国家或地区
              </label>
              <Input
                id="country"
                value={country}
                onChange={(event) => setCountry(event.target.value)}
                placeholder="摩洛哥、越南、巴西"
                className="h-10 bg-background"
                disabled={running}
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="industry" className="text-sm font-medium">
                企业领域
              </label>
              <Input
                id="industry"
                value={industry}
                onChange={(event) => setIndustry(event.target.value)}
                placeholder="水泥厂、纺织、物流"
                className="h-10 bg-background"
                disabled={running}
              />
            </div>
            <div className="space-y-1.5">
              <p className="text-sm font-medium">单次规模</p>
              <div className="grid grid-cols-2 gap-1.5">
                {PRESET_LIMITS.map((value) => (
                  <Button
                    key={value}
                    type="button"
                    variant={customLimit === "" && limit === value ? "default" : "outline"}
                    className="h-9 px-1 text-xs"
                    disabled={running}
                    onClick={() => {
                      setCustomLimit("")
                      setLimit(value)
                    }}
                  >
                    {value} 家
                  </Button>
                ))}
                <Input
                  inputMode="numeric"
                  aria-label="自定义家数"
                  placeholder="自定义"
                  value={customLimit}
                  disabled={running}
                  onChange={(event) => {
                    const digits = event.target.value.replace(/\D/g, "").slice(0, 4)
                    setCustomLimit(digits)
                    const typed = Number(digits)
                    if (digits && Number.isInteger(typed) && typed >= MIN_RUN_LIMIT && typed <= MAX_RUN_LIMIT) setLimit(typed)
                  }}
                  className="h-9 bg-background text-center text-xs"
                />
              </div>
              <p className={`text-xs ${customInvalid ? "text-destructive" : "text-muted-foreground"}`}>
                {customInvalid ? `请填 ${MIN_RUN_LIMIT} 到 ${MAX_RUN_LIMIT} 的整数。` : `自定义填 ${MIN_RUN_LIMIT} 到 ${MAX_RUN_LIMIT} 家。`}
              </p>
            </div>
            <div className="flex gap-2">
              <Button type="submit" className="h-10 flex-1" disabled={running || customInvalid || !country.trim() || !industry.trim()}>
                {running ? "挖掘中" : "开始挖掘"}
              </Button>
              <Button type="button" variant="outline" className="h-10" disabled={!running} onClick={stop}>
                停止
              </Button>
            </div>
          </form>

          <div className="mt-4 flex flex-wrap gap-1.5">
            {EXAMPLES.map((example) => (
              <Button
                key={`${example.country}-${example.industry}`}
                type="button"
                variant="secondary"
                size="sm"
                disabled={running}
                onClick={() => {
                  setCountry(example.country)
                  setIndustry(example.industry)
                }}
              >
                {example.country} · {example.industry}
              </Button>
            ))}
          </div>
          <p className="mt-3 text-xs leading-5 text-muted-foreground">
            示例只填入条件。开始后先用几分钟按行政区深入搜索，数量确定后才补全。公开页面上没有的电话、邮箱和联系人留空，不会编造。
          </p>

          <Separator className="my-5" />
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-medium">这台浏览器里的记录</p>
              <Button type="button" variant="outline" size="sm" disabled={running || history.length === 0} onClick={clearHistory}>
                清空记录
              </Button>
            </div>
            {history.length === 0 ? (
              <p className="text-xs leading-5 text-muted-foreground">完成一轮后会留下耗时。清空不会改掉上面填的国家和行业。</p>
            ) : (
              history.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => openHistory(item)}
                  className="block w-full rounded-lg border bg-background px-3 py-2 text-left hover:bg-muted"
                >
                  <span className="block text-sm">
                    {item.country} · {item.industry}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {item.companies.length} 家 · {item.createdAt}
                    {item.elapsedMs ? ` · ${formatElapsed(item.elapsedMs)}` : ""}
                  </span>
                </button>
              ))
            )}
          </div>
          <p className="mt-6 text-xs leading-5 text-muted-foreground">
            在 Windows 上双击 windows 文件夹里的「启动环球拓客.bat」，会以应用窗口打开这个工作台。
          </p>
        </aside>

        <main className="min-w-0 px-4 py-5 sm:px-6">
          <WorkflowStrip
            nodes={workflow.map((node) =>
              node.id === "find-gem"
                ? {
                    ...node,
                    title: industryBaseTitle(industry),
                    detail: node.status === "pending" ? industryBaseDetail(industry) : node.detail,
                  }
                : node,
            )}
          />

          <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="text-sm text-muted-foreground">{status}</p>
              {interpretation ? <p className="mt-1 max-w-3xl text-sm leading-6">{interpretation}</p> : null}
            </div>
            <div className="flex shrink-0 gap-2">
              <Button
                type="button"
                variant="outline"
                className="h-10"
                disabled={phase !== "done" || filling || !rows.some((row) => needsContactFill(row))}
                onClick={() => void fillMissing()}
              >
                {filling ? "正在补齐" : "补齐联系人"}
              </Button>
              <Button type="button" className="h-10" disabled={!rows.length || exporting || filling} onClick={() => void download()}>
                {exporting ? "正在生成表格" : "下载 Excel"}
              </Button>
            </div>
          </div>

          {phase === "enriching" || phase === "filling" ? (
            <Progress value={phase === "filling" ? (fillTotal ? Math.round((doneCount / fillTotal) * 100) : 0) : progress} className="mb-4">
              <ProgressLabel>
                {phase === "filling" ? `已补齐联系人 ${doneCount} / ${fillTotal}` : `已补全 ${readyCount} / ${rows.length}`}
              </ProgressLabel>
              <ProgressValue />
            </Progress>
          ) : null}

          {error ? (
            <p className="mb-4 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {error}
            </p>
          ) : null}

          {reports.length > 0 ? (
            <div className="mb-4 flex flex-wrap gap-2">
              {reports.map((report) => (
                <Badge key={report.source} variant={report.ok ? "secondary" : "destructive"} className="h-auto py-1 whitespace-normal">
                  {report.source} · {report.detail}
                </Badge>
              ))}
            </div>
          ) : null}

          {phase === "idle" ? (
            <section className="rounded-xl border border-dashed bg-card px-5 py-10">
              <p className="font-[family-name:var(--font-fraunces)] text-xs tracking-[0.18em] text-[oklch(0.5_0.08_55)]">
                FIELD DESK
              </p>
              <h2 className="mt-2 text-2xl font-semibold">先定国家，再定行业</h2>
              <p className="mt-2 max-w-xl text-sm leading-6 text-muted-foreground">
                例如摩洛哥和水泥厂。点开始后，上面的工作流会从触发跑到写入。对不上企业或工厂的结果会在判定这一步停掉，不会混进表格。
              </p>
            </section>
          ) : null}

          {phase !== "idle" && rows.length === 0 && phase !== "discovering" ? (
            <section className="rounded-xl border bg-card px-5 py-8">
              <h2 className="text-xl font-semibold">判定之后没有留下公司</h2>
              <p className="mt-2 max-w-xl text-sm leading-6 text-muted-foreground">
                企业库、百科分类和地图都跑过了。可以换一个更具体的行业，比如「水泥厂」而不是「建材」，或把国家写成中文、英文。
              </p>
            </section>
          ) : null}

          {phase === "discovering" ? (
            <section className="rounded-xl border bg-card px-5 py-8">
              <h2 className="text-xl font-semibold">正在深入搜索，数量还没定</h2>
              <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
                这一步按行政区逐个检索，大约要几分钟。名单确定之前不会出现在表里，也不会开始补电话、邮箱和联系人。
              </p>
            </section>
          ) : null}

          {rows.length > 0 ? (
            <>
              <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
                  {query.trim() ? <span>当前显示 {visible.length} 家</span> : null}
                  <span>{summary.companies} 家公司</span>
                  <span>{summary.plants} 个厂址</span>
                  <span>{summary.websites} 家有官网</span>
                  <span>{summary.emails} 家有邮箱</span>
                  <span>{summary.people} 家有关键联系人</span>
                  <span>{summary.reach} 家有关键人电话/邮箱</span>
                </div>
                <Input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="按公司、联系人或厂址查找"
                  aria-label="在结果中查找"
                  className="h-10 sm:w-72"
                />
              </div>
              {visible.length === 0 ? (
                <section className="rounded-xl border bg-card px-5 py-8">
                  <h2 className="text-xl font-semibold">名单里没有这家</h2>
                  <p className="mt-2 max-w-xl text-sm leading-6 text-muted-foreground">
                    没有和「{query.trim()}」对得上的公司、联系人或厂址。换一个名字再查，或清空搜索看全部 {rows.length} 家。
                  </p>
                  <Button type="button" variant="outline" className="mt-4 h-10" onClick={() => setQuery("")}>
                    清空搜索
                  </Button>
                </section>
              ) : null}
              {visible.length > 0 ? (
              <>
              <div className="hidden overflow-x-auto rounded-xl border bg-card md:block">
                <Table className="table-fixed text-xs">
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-[14%] text-xs">公司名称</TableHead>
                      <TableHead className="w-[14%] text-xs">地址</TableHead>
                      <TableHead className="w-[12%] text-xs">官网</TableHead>
                      <TableHead className="w-[12%] text-xs whitespace-normal!">公司电话 / 邮箱</TableHead>
                      <TableHead className="w-[9%] text-xs">关键联系人</TableHead>
                      <TableHead className="w-[8%] text-xs">职位</TableHead>
                      <TableHead className="w-[12%] text-xs">邮箱 / 电话</TableHead>
                      <TableHead className="text-xs">企业画像</TableHead>
                      <TableHead className="w-[8%] text-right text-xs">信息完整度</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visible.map((row) => (
                      <TableRow
                        key={row.id}
                        data-state={selectedId === row.id ? "selected" : undefined}
                        className="cursor-pointer"
                        onClick={() => setSelectedId(row.id === selectedId ? "" : row.id)}
                      >
                        <TableCell className="align-top whitespace-normal text-xs">
                          <CellText>{row.name}</CellText>
                        </TableCell>
                        <TableCell className="align-top whitespace-normal text-xs">
                          <CellText>{[row.address || "—", ...row.sites.slice(0, 2)].filter(Boolean).join("；")}</CellText>
                        </TableCell>
                        <TableCell className="align-top whitespace-normal text-xs">
                          {safeHref(officialWebsite(row.website)) ? (
                            <a href={safeHref(officialWebsite(row.website))} target="_blank" rel="noreferrer" className="line-clamp-2 leading-4 break-all text-[oklch(0.45_0.09_55)] underline-offset-2 hover:underline">
                              {officialWebsite(row.website).replace(/^https?:\/\//, "")}
                            </a>
                          ) : (
                            <CellText>官网未找到</CellText>
                          )}
                        </TableCell>
                        <TableCell className="align-top whitespace-normal text-xs">
                          <CellText>{[row.phones[0] || "电话未找到", row.emails[0] || "邮箱未找到"].join(" ")}</CellText>
                        </TableCell>
                        <TableCell className="align-top whitespace-normal text-xs">
                          <CellText>{row.contacts[0]?.name || (row.phase === "ready" ? "未找到" : "补全中")}</CellText>
                        </TableCell>
                        <TableCell className="align-top whitespace-normal text-xs">
                          <CellText>{row.contacts[0]?.title || (row.phase === "ready" ? "未标明" : "补全中")}</CellText>
                        </TableCell>
                        <TableCell className="align-top whitespace-normal text-xs">
                          <CellText>{[row.contacts[0]?.email || "邮箱未找到", row.contacts[0]?.phone || "电话未找到"].join(" ")}</CellText>
                        </TableCell>
                        <TableCell className="align-top whitespace-normal text-xs">
                          <CellText>{companyPortrait(row) || (row.phase === "ready" ? "公开资料里还没有可引用的画像" : "补全中")}</CellText>
                        </TableCell>
                        <TableCell className="text-right align-top text-xs tabular-nums">
                          <CellText>{`${row.completeness}%`}</CellText>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>

              <div className="space-y-3 md:hidden">
                {visible.map((row) => (
                  <button
                    key={row.id}
                    type="button"
                    onClick={() => setSelectedId(row.id === selectedId ? "" : row.id)}
                    className="block w-full rounded-xl border bg-card p-3 text-left"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <div className="font-medium">{row.name}</div>
                        <div className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                          {row.address || "地址未找到"}
                          {row.sites.length > 0 ? ` · 另有 ${row.sites.length} 处厂址` : ""}
                        </div>
                      </div>
                      <Badge variant="outline">{row.completeness}%</Badge>
                    </div>
                    <div className="mt-2 text-xs leading-5">
                      {row.phones[0] || "电话未找到"} · {row.emails[0] || "邮箱未找到"}
                    </div>
                  </button>
                ))}
              </div>

              {selected ? <CompanyDetail company={selected} /> : null}
              </>
              ) : null}
            </>
          ) : null}
        </main>
      </div>
    </div>
  )
}

function nodeChipClass(status: WorkflowNodeState["status"]): string {
  if (status === "done") return "border-[oklch(0.27_0.035_160)] bg-[oklch(0.27_0.035_160)] text-[oklch(0.96_0.012_90)]"
  if (status === "running") return "border-[oklch(0.68_0.13_52)] bg-[oklch(0.68_0.13_52)/0.18] text-[oklch(0.32_0.06_55)]"
  if (status === "failed") return "border-destructive/50 bg-destructive/10 text-destructive"
  if (status === "skipped") return "border-border bg-muted text-muted-foreground"
  return "border-dashed border-border bg-card text-muted-foreground"
}

function nodeStatusLabel(status: WorkflowNodeState["status"]): string {
  if (status === "done") return "已完成"
  if (status === "running") return "进行中"
  if (status === "failed") return "未完成"
  if (status === "skipped") return "已跳过"
  return "等待"
}

function WorkflowStrip({ nodes }: { nodes: WorkflowNodeState[] }) {
  return (
    <ol className="mb-3 flex w-full items-center gap-px">
      {nodes.map((node, index) => {
        const next = nodes[index + 1]
        return (
          <li key={node.id} className="flex min-w-0 items-center" style={{ flex: `${Math.max(node.title.length, 2)} 1 0` }}>
            <span
              title={node.detail}
              aria-label={`${node.title}，${nodeStatusLabel(node.status)}`}
              className={`inline-flex h-6 min-w-0 flex-1 items-center justify-center overflow-hidden rounded border px-px text-[10px] leading-none font-medium whitespace-nowrap ${nodeChipClass(node.status)}`}
            >
              {node.title}
            </span>
            {next ? <FlowLink active={next.status === "running"} /> : null}
          </li>
        )
      })}
    </ol>
  )
}

function FlowLink({ active }: { active: boolean }) {
  if (!active) {
    return (
      <span className="grid w-3 shrink-0 place-items-center text-[10px] text-muted-foreground" aria-hidden>
        →
      </span>
    )
  }
  return (
    <span className="flex w-3 shrink-0 items-center justify-center gap-px" aria-hidden>
      {[0, 1, 2].map((index) => (
        <span key={index} className="flow-dot" style={{ width: 3, height: 3, animationDelay: `${index * 0.18}s` }} />
      ))}
    </span>
  )
}

function CellText({ children }: { children: string }) {
  return <div className="line-clamp-2 leading-4 break-all">{children}</div>
}

function CompanyDetail({ company }: { company: Row }) {
  return (
    <section id="company-detail" className="mt-4 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">{company.name}</h2>
          <p className="text-sm text-muted-foreground">
            {company.country} · {company.industry}
            {company.phase !== "ready" ? " · 补全中" : ""}
          </p>
        </div>
        {safeHref(officialWebsite(company.website)) ? (
          <a href={safeHref(officialWebsite(company.website))} target="_blank" rel="noreferrer" className="text-sm text-[oklch(0.45_0.09_55)] underline-offset-2 hover:underline">
            打开官网
          </a>
        ) : null}
      </div>
      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <div>
          <h3 className="text-sm font-medium">基础信息</h3>
          <p className="mt-1 text-sm leading-6">{company.address || "地址未找到"}</p>
          {company.sites.length > 0 ? (
            <>
              <h3 className="mt-3 text-sm font-medium">其他厂址</h3>
              <ul className="mt-1 space-y-1 text-xs leading-5 text-muted-foreground">
                {company.sites.map((site) => (
                  <li key={site}>{site}</li>
                ))}
              </ul>
            </>
          ) : null}
          <p className="mt-2 text-sm">电话：{company.phones.join("、") || "未找到"}</p>
          <p className="text-sm">邮箱：{company.emails.join("、") || "未找到"}</p>
        </div>
        <div>
          <h3 className="text-sm font-medium">关键联系人</h3>
          {company.contacts.length === 0 ? (
            <p className="mt-1 text-sm text-muted-foreground">公开页面上没有识别到带职务的具名联系人。</p>
          ) : (
            <ul className="mt-1 space-y-2">
              {company.contacts.map((contact) => (
                <li key={`${contact.name}-${contact.title}`} className="text-sm leading-6">
                  <span className="font-medium">{contact.name}</span>
                  {contact.title ? ` · ${contact.title}` : ""}
                  <span className="block text-xs text-muted-foreground">
                    {[contact.phone || "电话未找到", contact.email || "邮箱未找到"].join(" · ")}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      <div className="mt-4">
        <h3 className="text-sm font-medium">近年关键动态</h3>
        {company.developments.length === 0 ? (
          <p className="mt-1 text-sm text-muted-foreground">近四年没有检索到可引用的公开报道。</p>
        ) : (
          <ul className="mt-1 space-y-2">
            {company.developments.map((item) => (
              <li key={item.title} className="text-sm leading-6">
                <span className="text-muted-foreground">{item.date}</span> {item.title}
                {item.publisher ? ` · ${item.publisher}` : ""}
                {safeHref(item.url) ? (
                  <a href={safeHref(item.url)} target="_blank" rel="noreferrer" className="ml-2 text-xs text-[oklch(0.45_0.09_55)] underline-offset-2 hover:underline">
                    原文
                  </a>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
      {company.notes.some((note) => !/^另有 \d+ 处厂址/.test(note) && !note.startsWith("厂区编号：")) ? (
        <p className="mt-3 text-xs leading-5 text-muted-foreground">
          {company.notes.filter((note) => !/^另有 \d+ 处厂址/.test(note) && !note.startsWith("厂区编号：")).join(" ")}
        </p>
      ) : null}
      <div className="mt-2 text-xs leading-5 text-muted-foreground">
        <p>信息来源</p>
        {listedSources(company).length === 0 ? (
          <p>尚未标注</p>
        ) : (
          <ul className="mt-1 space-y-1">
            {listedSources(company).map((source) => (
              <li key={`${source.label}-${source.url}`}>
                {safeHref(source.url) ? (
                  <a href={safeHref(source.url)} target="_blank" rel="noreferrer" className="text-[oklch(0.45_0.09_55)] underline-offset-2 hover:underline">
                    {source.label}
                  </a>
                ) : (
                  source.label
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}
