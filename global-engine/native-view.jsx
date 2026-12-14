import {contactStrip} from "./lib/workflow/contact-strip";
import {phaseStrip} from "./lib/workflow/phase-strip";
import { createRoot } from "react-dom/client";
import { Workbench } from "@/components/workbench";
import { idleWorkflow } from "@/lib/workflow/graph";
import { GroupedResults } from "./results-table";
import { hasDirect } from "./lib/mining/attribution";
import { contactView } from "./lib/contact-quality";
import { CreatePicker } from "./create-picker";
import { version } from "../package.json";
import { stageProgress } from "./lib/stage-progress";

const versionLabel = document.getElementById("project-version");
if (versionLabel) versionLabel.textContent = "项目版本 v" + version;
const safe = (s) =>
  String(s ?? "").replace("联系人阶段已暂停。","").replace(/deepseek|codex|chatgpt|\bgpt\b/gi, "研究服务");
function mount(id) {
  const host = document.getElementById(id);
  const shadow = host.attachShadow({ mode: "open" }),
    css = document.createElement("link"),
    view = document.createElement("div");
  css.rel = "stylesheet";
  css.href = "/delivery.css";
  shadow.append(css, view);
  if (id === "native-create") {
    const pickerCss = document.createElement("link");
    pickerCss.rel = "stylesheet";
    pickerCss.href = "/create-picker.css";
    shadow.append(pickerCss);
  }
  return createRoot(view);
}
const create = mount("native-create");
create.render(
  <Workbench
    desk={{
      picker: (field, select, disabled) => <CreatePicker field={field} select={select} disabled={disabled} />,
      submit: (country, industry, target) =>
        window.submitNative(country, industry, target),
    }}
  />,
);
const delivery = mount("delivery");
const archive = mount("library-rows");
const archiveDate = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai" });
window.renderLibrary = (entries, filters) => {
  const sources = new Map();
  const rows = entries.map(({ run, created, company }) => {
    const id = run + "/" + company.id;
    const params = new URLSearchParams({ run, company: company.id });
    sources.set(id, { href: "/?" + params + "#results", date: archiveDate.format(created) });
    return contactView({ ...company, id, notes: company.notes.map(safe) });
  });
  archive.render(rows.length ? <GroupedResults rows={rows} filters={filters} sourceFor={(id) => sources.get(id)} /> : null);
};
function displayedWorkflow(data) {
  const {job, nativeState, contactBatch} = data;
  const native = nativeState?.workflow;
  const nodes = (native?.length ? native : data.workflow?.length ? data.workflow : idleWorkflow())
    .map(node => ({...node}));
  // Older runs stored the workflow at the end of discovery, before processing the companies.
  const p = job.progress;
  if (!native?.length && job.status === "done" && job.phase === "enrich" &&
      p?.total > 0 && p.successful === p.total) {
    for (const node of nodes) {
      if (node.status === "pending" && ["linkedin","enrich","score","write"].includes(node.id)) {
        node.status = "done";
        node.detail = "逐企背调已结束，已回收 " + p.successful + " 家档案";
      }
    }
  }
  if (contactBatch) {
    const state = {queued:"pending", running:"running", done:"done", failed:"failed", cancelled:"skipped", partial:"failed"}[contactBatch.status];
    let node = nodes.find(n => n.id === "contacts");
    if (!node) { node = {...idleWorkflow().find(n => n.id === "contacts")}; nodes.push(node); }
    if (state) {
      node.status = state;
      node.detail = "联系人补齐已处理 " + contactBatch.processed + "/" + contactBatch.total + " 家";
    }
  }
  return nodes;
}
function CompactStrip({data,stages,contacts}) {
  const short={trigger:"启动",locate:"定位",review:"复查",merge:"去重",write:"名单",delivery:"交付",
    site:"官网",industry:"采购",company:"领英企业",profile:"领英个人",reach:"电话邮箱",proof:"核验",save:"入档"};
  const channels=[["名录","本轮发现的名录原件"],["企业库","企业库、百科与地图"],["百科","企业库、百科与地图"],["地图","企业库、百科与地图"],["年报","全国厂级名录"],["许可","认证与运营许可"],["法人","按行业代码"],["底表","行业厂站底表"],["分区","分区补漏"]];
  const nodes=stages.flatMap(n=>{
    if(n.id==="search")return channels.map(([title,prefix])=>{
      const reports=(data.reports||[]).filter(r=>r.source.startsWith(prefix));
      return {title,detail:reports.map(r=>r.source+" · "+r.detail).join("；")||prefix,
        status:reports.length?(reports.some(r=>!r.ok)?"failed":"done"):n.status==="failed"?"skipped":n.status};
    });
    if(n.id==="people")return contacts.map(c=>({title:short[c.id],latest:c.latest,detail:c.title+(c.recent?" · 近期有检索或处理记录":" · 逐企并行调查"),
      status:n.status==="running"&&!c.recent?"pending":n.status}));
    return [{title:short[n.id],detail:n.title+" · "+n.detail,status:n.status}];
  });
  // One pointer for parallel work. Activity records arrive newest first.
  let current=nodes.findIndex(n=>n.latest && n.status==="running");
  if(current<0) current=nodes.findIndex(n=>n.status==="running");
  if(current<0 && stages.some(n=>n.id==="people"&&n.status==="running"))
    current=nodes.findIndex(n=>n.title===short.site);
  const labels={done:"阶段结束",running:"处理中",pending:"等待",failed:"有缺口",skipped:"跳过"};
  return <div style={{containerType:"inline-size",marginBottom:12}}>

    <ol aria-label="调查流程" style={{display:"flex",alignItems:"center",whiteSpace:"nowrap",overflowX:"auto",fontSize:"clamp(9px,1.1cqw,12px)",padding:0,margin:0,listStyle:"none"}}>
      {nodes.map(({title,detail,status},i)=>{
        const filled=status==="done"||status==="failed";
        const background=filled?"#2861a9":"#fff",color=filled?"#fff":"#2861a9";
        return <li key={title} style={{display:"flex",alignItems:"center",flex:"1 0 auto"}}>
          {i>0&&<span aria-hidden="true" className={i===current?"stage-pointer":undefined} style={{color:"#2861a9",fontSize:"0.84em",width:"clamp(5px,0.85cqw,12px)",textAlign:"center"}}>→</span>}
          <span aria-label={title+"，"+labels[status]} title={detail+" · "+labels[status]} style={{flex:1,textAlign:"center",padding:"4px clamp(0px,calc(1cqw - 7px),4px)",lineHeight:1.2,fontWeight:500,background,color,border:filled?"1px solid #2861a9":"1px dashed #9bb7dd",borderRadius:4}}>{title}</span>
        </li>
      })}
    </ol>
  </div>
}
window.renderDelivery = ({ data, feedback, fillMissing, download }) => {
  const { job, cards, contactBatch: batch, nativeState: n } = data;
  const strip=job.phase==="discover"||job.progress.scope==="key_roles"||job.progress.outcome==="discovery_only"?phaseStrip(data):null;
  const peopleStage=strip?.nodes.find(node=>node.id==="people");
  const showRecent=peopleStage?.status==="running";
  const contactNodes=contactStrip(showRecent?data.researchActivity:[],batch?.startedAt||0);
  const terminal = !["queued", "running"].includes(job.status);
  const standalone = batch && ["running", "queued"].includes(batch.status);
  const phase = standalone
    ? "filling"
    : terminal
      ? job.status === "failed"
        ? "error"
        : "done"
      : n?.phase || (job.phase === "discover" ? "discovering" : "enriching");
  const elapsed = batch?.startedAt
    ? Math.max(0, (batch.finishedAt ?? batch.observedAt) - batch.startedAt)
    : 0;
  const caption =
    {
      queued: "联系人补齐排队中",
      running: "正在补齐联系人",
      partial: batch?.timeLimit ? "补齐已到时间上限" : "本批补齐部分完成",
      done: "本批补齐已完成",
      cancelled: "本批补齐已取消",
      failed: "本批补齐失败",
    }[batch?.status] || "";
  const time =
    batch?.status === "running"
      ? "已用 " +
        Math.floor(elapsed / 60000) +
        " 分 · " +
        (batch.processed >= 3 && elapsed >= 20000
          ? "预计还需约 " +
            Math.ceil((elapsed * batch.remaining) / batch.processed / 60000) +
            " 分钟"
          : "剩余时间估算中")
      : "";
  const summary =
    batch && !standalone
      ? [
          caption,
          "已处理 " + batch.processed + "/" + batch.total + " 家",
          batch.changed != null ? "更新 " + batch.changed + " 家" : "",
          batch.unchanged != null ? "无新增 " + batch.unchanged + " 家" : "",
          batch.remaining ? "剩余 " + batch.remaining + " 家" : "",
          elapsed ? "总用时 " + Math.round(elapsed / 1000) + " 秒" : "",
        ]
          .filter(Boolean)
          .join(" · ")
      : "";
  const s = {
    phase,
    rows: cards.map((c) => ({
      ...c,
      notes: c.notes.map(safe),
      phase: terminal || job.phase === "enrich" ? "ready" : "basic",
    })),
    workflow: strip?.nodes ?? displayedWorkflow(data),
    reports: data.reports,
    interpretation: safe(n?.interpretation || data.interpretation),
    industry: job.industry,
    status: [
      safe(
        terminal
          ? (job.status === "done" ? "任务已完成 · " : "") + job.note
          : job.phase === "discover"
            ? job.note
            : n?.status || job.note,
      ),
      feedback,
      standalone
        ? caption +
          " " +
          batch.processed +
          "/" +
          batch.total +
          "（" +
          Math.floor((100 * batch.processed) / batch.total) +
          "%）"
        : summary,
      time,
    ]
      .filter(Boolean)
      .join(" · "),
    doneCount: standalone
      ? batch.processed
      : (n?.doneCount ?? job.progress.processed),
    fillTotal: standalone ? batch.total : (n?.fillTotal ?? 0),
    error: job.status === "failed" ? safe(job.note) : "",
  };
  const meter = stageProgress({
    phase,
    note: safe(job.note),
    running: phase === "filling"
      ? (standalone ? batch.status === "running" : job.status === "running")
      : job.status === "running",
    updated: standalone
      ? data.follow?.find(item => item.id === batch.id)?.updated ?? job.updated
      : job.updated,
    observedAt: Date.now(),
    done: s.doneCount,
    total: phase === "filling" ? s.fillTotal : job.progress.total,
    activity: phase === "discovering" ? data.researchActivity : undefined,
  });
  delivery.render(
    <Workbench
      key={job.id}
      desk={{
        directCount: cards.filter(c=>c.contacts.some(hasDirect)).length,
        canFill: cards.some(c=>!c.contacts.some(hasDirect)),
        discoveryOnly: !terminal && job.phase === "discover",
        snapshot: s,
        stageStrip: strip && <CompactStrip data={data} stages={strip.nodes} contacts={contactNodes} />,
        stageMeter: meter && (
          <div className="stage-meter" data-stale={meter.stale}>
            <progress aria-label={meter.label + "阶段进度"} value={meter.counts?.done} max={meter.counts?.total} />
            <div className="stage-meter-caption">
              <span>{meter.label}{meter.counts ? " · 已完成 " + meter.counts.done + "/" + meter.counts.total + " " + meter.counts.unit : ""}</span>
              <span title={new Date(meter.lastAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}>
                {meter.stale ? "暂未收到新回执 · " : "距上次更新 · "}
                {meter.seconds < 60 ? meter.seconds + " 秒" : Math.floor(meter.seconds / 60) + " 分 " + meter.seconds % 60 + " 秒"}
              </span>
            </div>
          </div>
        ),
        initialCompanyId: new URLSearchParams(location.search).get("company"),
        fill: () => fillMissing(),
        download,
        cancel: () => document.getElementById("cancel").click(),
      }}
    />,
  );
};
window.dispatchEvent(new Event("delivery-ready"));
