import { useState, useEffect } from "react"
import {createRoot} from "react-dom/client"
import {Button} from "./ui/button"
import {Input} from "./ui/input"
import {Badge} from "./ui/badge"
import {Table,TableHeader,TableBody,TableRow,TableCell,TableHead} from "./ui/table"
import {Progress,ProgressLabel,ProgressValue} from "./ui/progress"
import {idleWorkflow} from "./lib/workflow/graph"
import {matchesLeadQuery} from "./lib/search"
import {companyPortrait} from "./lib/portrait"
import {resultSummary} from "./lib/summary"
import {isSourceDocument,officialWebsite,sourceHost} from "./lib/site"
import {industryBaseTitle,industryBaseDetail} from "./data/industries"
import type {Company,SourceReport,WorkflowNodeState} from "./lib/types"
type Row=Company & {phase:"ready"|"basic"}
type JobProgress={total:number;processed:number;stage:string;etaMinutes:number|null;elapsedMs:number}
type Snapshot={summary:{direct:number};job:{id:string;industry:string;status:string;phase:string;note:string;progress:JobProgress};cards:Company[];contactBatch:null|{status:string;processed:number;total:number;changed:number|null;remaining:number;unchanged:number|null;errors:number;timeLimit:boolean;startedAt:number|null;finishedAt:number|null;observedAt:number};reports:SourceReport[];workflow:WorkflowNodeState[];interpretation:string}
type View={data:Snapshot;fillMissing:(id?:string)=>void;download:()=>void;feedback:string}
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

function Delivery({data,fillMissing,download,feedback}:View){
 const {job,contactBatch:batch}=data
 const filling=batch?.status==="running", batchActive=filling||batch?.status==="queued"
 const live=job.status==="running", locked=live||job.status==="queued"||batchActive
 const phase=filling?"filling":live?(job.phase==="discover"?"discovering":"enriching"):"done"
 const industry=job.industry
 const rows:Row[]=data.cards.map(c=>({...c,phase:live?"basic":"ready"}))
 const [query,setQuery]=useState(""),[selectedId,setSelectedId]=useState(new URLSearchParams(location.search).get("company")||"")
 const visible=rows.filter(c=>matchesLeadQuery(c,query)), selected=visible.find(c=>c.id===selectedId)
 useEffect(()=>{if(selectedId)document.querySelector("#delivery")?.shadowRoot?.querySelector("#company-detail")?.scrollIntoView({block:"nearest"})},[selectedId])
 const summary={...resultSummary(rows),reach:data.summary.direct},reports=data.reports||[],interpretation=data.interpretation||""
 const readyCount=job.progress.processed, fillTotal=batch?.total||0,doneCount=batch?.processed||0
 const progress=job.progress.total?Math.floor(100*readyCount/job.progress.total):0
 const tail=({done:"任务已完成",running:job.note,queued:"等待执行",partial:"部分完成 · "+job.note,cancelled:"任务已取消",failed:"任务失败 · "+job.note} as Record<string,string>)[job.status] || job.note
 const bStatus=batch?({queued:"联系人补齐排队中",running:"正在补齐联系人",done:"本批补齐已完成",partial:batch.timeLimit?"补齐已到时间上限":"本批补齐部分完成",cancelled:"本批补齐已取消",failed:"本批补齐失败"} as Record<string,string>)[batch.status]:""
 const seconds=batch?.startedAt?Math.max(0,(batch.observedAt-batch.startedAt)/1000):0
 const timing=filling?"已用 "+Math.floor(seconds/60)+" 分 · "+(seconds>=20&&doneCount>=3?"预计还需约 "+Math.ceil(seconds*batch.remaining/doneCount/60)+" 分钟":"剩余时间估算中"):""
 const batchText=batch?[bStatus, batchActive?doneCount+"/"+fillTotal+" 家（"+Math.floor(100*doneCount/Math.max(fillTotal,1))+"%）":(batch.changed==null?"已处理 "+doneCount+" 家":"更新 "+batch.changed+" 家 · 无新增 "+batch.unchanged+" 家"),batch.errors?"异常 "+batch.errors+" 家":"",!batchActive&&batch.remaining?"剩余 "+batch.remaining+" 家":""].filter(Boolean).join(" · "):""
 const status=tail
 const error=""
 const workflow=(data.workflow?.length?data.workflow:idleWorkflow()).map(n=>{
   if(["linkedin","enrich","score","write"].includes(n.id) && (live&&job.phase==="enrich"||job.status==="done"))return {...n,status:job.status==="done"?"done" as const:"running" as const}
   if(live&&job.phase==="discover"&&({directory:"find-registry",regional:"find-map",review:"exhaust",identity:"qualify"} as Record<string,string>)[job.progress.stage]===n.id)return {...n,status:"running" as const}
   return {...n}
 })
 if(batch){const n=workflow.find(n=>n.id==="contacts") ?? {id:"contacts",title:"补齐联系人",status:"pending",kind:"enrichment",detail:""}; if(!workflow.includes(n))workflow.push(n); {n.status=filling?"running":batch.status==="done"?"done":"pending";n.detail=status}}
 return (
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
              <p id="status" className="text-sm text-muted-foreground">{status}</p><p id="batch-state" role="status" title={batch?"已处理 "+doneCount+"/"+fillTotal+" 家"+(batch.finishedAt && batch.startedAt?" · 总用时 "+Math.round((batch.finishedAt-batch.startedAt)/1000)+" 秒":""):""}>{batchText}</p><p id="follow" role="status">{feedback}</p><small id="time-estimate">{timing || (live && job.progress.etaMinutes?"预计还需约 "+job.progress.etaMinutes+" 分钟":"")}</small>
              {interpretation ? <p className="mt-1 max-w-3xl text-sm leading-6">{interpretation}</p> : null}
            </div>
            <div className="flex shrink-0 gap-2">
              <Button
                type="button"
                variant="outline"
                className="h-10"
                id="batch" disabled={locked || !rows.length}
                onClick={() => void fillMissing()}
              >
                {filling ? "正在补齐" : "补齐联系人"}
              </Button>
              <Button type="button" className="h-10" disabled={!rows.length} onClick={() => void download()}>
                下载 Excel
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

          {rows.length === 0 && phase !== "discovering" ? (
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
                        tabIndex={0} onKeyDown={event=>{if(event.target===event.currentTarget && (event.key==="Enter" || event.key===" ")){event.preventDefault();setSelectedId(row.id===selectedId?"":row.id)}}} className="cursor-pointer"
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
                    data-mobile-company={row.id} className="block w-full rounded-xl border bg-card p-3 text-left"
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

              {selected ? <><CompanyDetail company={selected} /><Button disabled={locked} onClick={()=>fillMissing(selected.id)}>补齐此公司联系人</Button></> : null}
              </>
              ) : null}
            </>
              ) : null}
        </main>
  )
}
function nodeChipClass(status: WorkflowNodeState["status"]): string {
  if (status === "done") return "border-primary bg-primary text-primary-foreground"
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
const host=document.getElementById("delivery")!
const shadow=host.attachShadow({mode:"open"})
const sheet=document.createElement("link");sheet.rel="stylesheet";sheet.href="/delivery.css"
const mount=document.createElement("div");shadow.append(sheet,mount)
const root=createRoot(mount)
Object.assign(window,{renderDelivery:(props:View)=>root.render(<Delivery key={props.data.job.id} {...props}/>)})
window.dispatchEvent(new Event("delivery-ready"))
