import { industryBaseDetail, industryBaseTitle } from "../../data/industries"
import type { SourceReport, WorkflowNodeState } from "../types"

export function idleWorkflow(): WorkflowNodeState[] {
  return [
    { id: "trigger", title: "触发", kind: "trigger", status: "pending", detail: "手动运行。输入是国家或地区，加上企业领域。" },
    { id: "find-registry", title: "企业库", kind: "enrichment", status: "pending", detail: "只在该国的企业条目里按领域找。" },
    { id: "find-wiki", title: "百科分类", kind: "enrichment", status: "pending", detail: "读该国该行业的公司分类，和上面并行。" },
    { id: "find-map", title: "地图场所", kind: "enrichment", status: "pending", detail: "找厂区和经营场所，和上面并行。" },
    { id: "find-gem", title: "行业底表", kind: "enrichment", status: "pending", detail: industryBaseDetail("") },
    { id: "merge", title: "合并", kind: "merge", status: "pending", detail: "先把已经找到的公司并成一份名单。" },
    { id: "exhaust", title: "多轮搜索复查", kind: "enrichment", status: "pending", detail: "合并后查协会、监管、认证、粉磨、许可、工商登记、运营执照和招标项目，再按地区换词。连续 3 轮没有新增公司或厂址才结束。" },
    { id: "news-leads", title: "新闻线索", kind: "enrichment", status: "pending", detail: "新闻和研报不进名单。从标题里抽出公司名，再搜一轮官网和公司页面。" },
    { id: "screen", title: "模型甄别", kind: "conditional", status: "pending", detail: "判定前用大模型看一遍名单，去掉新闻、排行榜、表头、年份和报告题目。" },
    { id: "qualify", title: "判定", kind: "conditional", status: "pending", detail: "模型甄别之后，才确定最终家数。城市、人物、列表和新闻标题在这里结束。" },
    { id: "linkedin", title: "领英", kind: "enrichment", status: "pending", detail: "每家必查 LinkedIn 公开公司页和人物页，提取关键联系人与职位。" },
    { id: "enrich", title: "逐家背调", kind: "enrichment", status: "pending", detail: "每家查官网、联系页、领英和企业库。缺电话、邮箱或联系人时换下一页，再写企业画像。" },
    { id: "score", title: "记分", kind: "code", status: "pending", detail: "按已经写上的字段算完整度，不靠模型。" },
    { id: "write", title: "写入", kind: "write", status: "pending", detail: "放进这张表。结束后导出 Excel。" },
    { id: "contacts", title: "补齐联系人", kind: "enrichment", status: "pending", detail: "写入后自动补齐还没有联系人或联系方式的公司。直连优先，只有总机或公共邮箱时会注明。" },
  ]
}

export function workflowFromFind(input: {
  country: string
  industry: string
  reports: SourceReport[]
  kept: number
  dropped: number
  sweeps?: number
  reason?: "limit" | "dry" | "paused"
}): WorkflowNodeState[] {
  const nodes = idleWorkflow()
  const base = nodes.find((node) => node.id === "find-gem")
  if (base) base.title = industryBaseTitle(input.industry)
  const bySource = new Map(input.reports.map((report) => [report.source, report]))
  const registry = bySource.get("企业库")
  const wiki = bySource.get("百科分类")
  const lists = bySource.get("行业名录")
  const map = bySource.get("开放地图")
  const deep = bySource.get("分区深搜")
  const plants = bySource.get("行业底表")
  const exhaust = bySource.get("多轮搜索复查")
  const newsLeads = bySource.get("新闻线索")
  const screen = bySource.get("模型甄别")
  const wikiDetail = [wiki?.detail, lists?.detail].filter(Boolean).join("；") || "百科和行业名录没有返回"
  fill(nodes, "trigger", "done", `手动运行：${input.country} · ${input.industry}`)
  fill(nodes, "find-registry", registry?.ok === false ? "failed" : "done", registry?.detail || "企业库没有返回")
  fill(nodes, "find-wiki", wiki?.ok === false && lists?.ok === false ? "failed" : "done", wikiDetail)
  const mapDetail = [map?.detail, deep?.detail].filter(Boolean).join("；") || "地图没有返回"
  fill(nodes, "find-map", map?.ok === false ? "failed" : "done", mapDetail)
  fill(nodes, "find-gem", plants?.ok === false ? "failed" : "done", plants?.detail || "行业底表没有返回")
  const passes = input.sweeps ?? 1
  const loopDetail =
    input.reason === "limit"
      ? `深入搜索后确认 ${input.kept} 家，已到这一轮的规模上限`
      : passes > 1
        ? `深入搜索后再翻了 ${passes - 1} 页名录，确认 ${input.kept} 家，之后才开始补全`
        : `深入搜索后确认 ${input.kept} 家，之后才开始补全`
  fill(nodes, "merge", "done", loopDetail)
  fill(nodes, "exhaust", exhaust?.ok === false ? "failed" : "done", exhaust?.detail || "多轮搜索复查没有返回")
  if (!newsLeads) fill(nodes, "news-leads", "skipped", "这一轮没有新闻线索")
  else fill(nodes, "news-leads", newsLeads.ok === false ? "failed" : "done", newsLeads.detail)
  if (!screen) fill(nodes, "screen", "skipped", "这一轮没有做模型甄别")
  else fill(nodes, "screen", screen.detail.includes("已跳过") ? "skipped" : screen.ok === false ? "failed" : "done", screen.detail)
  fill(
    nodes,
    "qualify",
    "done",
    input.dropped > 0 ? `留下 ${input.kept} 家，判定时去掉 ${input.dropped} 条不像企业的结果` : `留下 ${input.kept} 家，没有需要剔除的杂项`,
  )
  fill(nodes, "linkedin", input.kept > 0 ? "pending" : "skipped", input.kept > 0 ? "等逐家背调时必查领英公开页" : "没有企业，这一步不跑")
  fill(nodes, "enrich", input.kept > 0 ? "pending" : "skipped", input.kept > 0 ? "等这一轮开始逐家背调" : "没有企业，这一步不跑")
  fill(nodes, "score", input.kept > 0 ? "pending" : "skipped", input.kept > 0 ? "补全后按字段记分" : "没有企业可记分")
  fill(nodes, "write", input.kept > 0 ? "pending" : "skipped", input.kept > 0 ? "补全后写入表格" : "没有可写入的公司")
  fill(nodes, "contacts", input.kept > 0 ? "pending" : "skipped", input.kept > 0 ? "写入后自动补齐缺少的联系人" : "没有公司，这一步不跑")
  return nodes
}

function fill(nodes: WorkflowNodeState[], id: string, status: WorkflowNodeState["status"], detail: string) {
  const node = nodes.find((item) => item.id === id)
  if (!node) return
  node.status = status
  node.detail = detail
}
