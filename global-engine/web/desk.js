"use strict";
const el = (id) => document.getElementById(id);
const text = (tag, value, cls) => {
  const n = document.createElement(tag);
  n.textContent = value;
  if (cls) n.className = cls;
  return n;
};
const safe = (s) =>
  String(s ?? "").replace(/deepseek|codex|chatgpt|\bgpt\b/gi, "研究服务");
const stateNames = {
  queued: "等待执行",
  running: "执行中",
  done: "任务已完成",
  partial: "部分完成",
  failed: "执行失败",
  cancelled: "已取消",
};
const active = (j) => j && ["running", "queued"].includes(j.status);
let run = new URLSearchParams(location.search).get("run") || "",
  current,
  refreshing = false,
  lastUpdated = 0,
  elapsedObservedAt = 0;
let batchRevision = 0;
const batchRequests = new Set();
async function api(path, data) {
  const r = await fetch(
    "/api/" + path,
    data === undefined
      ? { cache: "no-store", signal: AbortSignal.timeout(12000) }
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        },
  );
  const v = await r.json();
  if (!r.ok) throw Error(v.error || "工作台连接失败");
  return v;
}
function fail(e) {
  el("error").textContent = e.message;
  el("error").hidden = false;
}
function show() {
  const tabs=["overview","create","results","library"];
  const hash=location.hash.slice(1);
  const tab=tabs.includes(hash)?hash:run?"results":"overview";
  document.body.dataset.tab=tab;
  el("page-title").textContent=({overview:"从线索，到值得开发的客户",create:"定义本次研究方向",library:"主动式深度客户挖掘系统",results:"主动式深度客户挖掘系统"})[tab];
  for (const id of tabs) {
    el(id).hidden = id !== tab;
    el("nav-" + id).classList.toggle("on", id === tab);
  }
  if (tab === "library") {
    archivedRuns = undefined;
    void loadLibrary();
  }
}
function selectRun(id) {
  el("task-number").hidden = true;
  run = id;
  current = undefined;
  lastUpdated = 0;
  el("detail").hidden = true;
  el("connection").hidden = true;
  batchRevision++;
  feedback="";
  const url = new URL(location.href);
  url.searchParams.set("run", id);
  url.searchParams.delete("company");
  url.hash = "results";
  history.replaceState(null, "", url);
  show();
}
function renderElapsed() {
  const job = current?.job;
  const baseline = job?.progress?.elapsedMs;
  const known = Number.isFinite(baseline);
  el("task-timer").hidden = !known;
  if (!known) return;
  const elapsed = baseline + (job.status === "running" ? performance.now() - elapsedObservedAt : 0);
  const seconds = Math.floor(Math.max(0, elapsed) / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const remainder = seconds % 60;
  const timer = el("task-elapsed");
  timer.dateTime = `PT${hours}H${minutes}M${remainder}S`;
  timer.textContent = [hours, minutes, remainder].map(unit => String(unit).padStart(2, "0")).join(":");
}
function link(label, url) {
  try {
    const u = new URL(url);
    if (!["http:", "https:"].includes(u.protocol)) throw Error();
    const a = text("a", label);
    a.href = u.href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    return a;
  } catch {
    return text("span", label);
  }
}
let feedback="";
let recentActivity;
function paint(){
  if(!current || !window.renderDelivery)return;
  window.renderDelivery({data:current,feedback,fillMissing:fill,download:()=>{location.href="/api/runs/"+run+"/excel"}});
}
window.addEventListener("delivery-ready",paint);
async function fill(id){
  const selected=run;
  if(batchRequests.has(selected))return;
  batchRequests.add(selected);
  try{
    const r=await api("runs/"+selected+"/contacts",id?{companyId:id}:{});
    if(selected!==run)return;
    feedback=r.added?"":r.reason==="no-need"?"所选企业资料已齐，无须补齐":"所选企业已在队列";
    if(r.batch){batchRevision++;current.contactBatch=r.batch;}
    paint();await refresh();
  }catch(e){fail(e)}finally{batchRequests.delete(selected)}
}
const dateTime=(ms)=>new Date(ms).toLocaleString("zh-CN",{hour12:false});
const recordDay = new Intl.DateTimeFormat("zh-CN",{timeZone:"Asia/Shanghai",year:"numeric",month:"long",day:"numeric"});
const recordTime = new Intl.DateTimeFormat("zh-CN",{timeZone:"Asia/Shanghai",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
let recordSignature;
function renderRecords(list) {
  const signature = JSON.stringify(list.map(j => [j.id,j.created,j.country,j.industry,j.status,j.phase,j.saved]));
  if (signature === recordSignature) return;
  recordSignature = signature;
  const fragment = document.createDocumentFragment();
  let lastDay;
  for (const j of list) {
    const day = recordDay.format(j.created);
    if (day !== lastDay) fragment.append(text("h3",day));
    lastDay = day;
    const row = text("a","","record-row");
    row.href = "/?run="+encodeURIComponent(j.id)+"#results";
    const info = text("div","","record-info");
    const stage = ({done:"调查结束",partial:"部分完成",failed:"调查失败",cancelled:"手动取消",queued:"等待执行"})[j.status]
      || (j.phase === "enrich" ? "逐家背调" : "调查中");
    info.append(text("b",j.country+" · "+j.industry),text("small",stage+" · 已建档 "+j.saved+" 家"));
    const badge = text("span",j.status==="done"?"已完成":stateNames[j.status],"record-status");
    badge.dataset.status = j.status;
    row.append(text("time",recordTime.format(j.created)),info,badge);
    fragment.append(row);
  }
  if (!list.length) fragment.append(text("p","暂无任务记录。"));
  el("record-list").replaceChildren(fragment);
  el("open-clear").disabled = !list.length;
}
const clearDialog = el("clear-dialog");
el("open-clear").onclick = () => {
  el("clear-error").hidden = true;
  clearDialog.showModal();
  el("clear-cancel").focus();
};
el("clear-cancel").onclick = () => clearDialog.close();
clearDialog.addEventListener("cancel", event => {
  if (el("clear-confirm").disabled) event.preventDefault();
});
el("clear-confirm").onclick = async () => {
  el("clear-confirm").disabled = el("clear-cancel").disabled = true;
  try {
    await api("records/clear",{confirm:"clear-all-records"});
    history.replaceState(null,"","/#create");
    location.reload();
  } catch (error) {
    el("clear-error").textContent = error.message;
    el("clear-error").hidden = false;
    el("clear-confirm").disabled = el("clear-cancel").disabled = false;
  }
};
async function overview(list){
  const today=new Intl.DateTimeFormat("zh-CN",{timeZone:"Asia/Shanghai"});
  const day=today.format(Date.now());
  el("overview-total").textContent=list.length;
  el("overview-done").textContent=list.filter(j=>j.status==="done").length;
  el("overview-today").textContent=list.filter(j=>today.format(j.created)===day).length;
  el("overview-active").textContent=list.filter(j=>j.status==="running").length;
  const rows=list.slice(0,5).map(j=>{
    const a=text("a","","task-row"), label=text("div","");
    a.href="/?run="+encodeURIComponent(j.id)+"#results";
    label.append(text("b",j.country+" · "+j.industry),text("small",dateTime(j.created)));
    a.append(label,text("span",stateNames[j.status],"tag"),text("span","→"));
    return a;
  });
  el("overview-runs").replaceChildren(...(rows.length?rows:[text("p","还没有研究任务。设定一个市场和客群，开始建立第一份档案。","empty")]));
  el("overview-cards").textContent=String((await api("library?countOnly=1")).total).padStart(2,"0");
}
async function refresh() {
  if (refreshing) return;
  refreshing = true;
  let detailRead = false;
  let selected = run;
  try {
    const list = await api("runs");
    renderRecords(list);
    if (run && !list.some(j => j.id === run)) {
      run = "";
      current = undefined;
      el("task-number").hidden = true;
      if (!el("library").hidden) void loadLibrary();
    }
    if(!el("overview").hidden)await overview(list);
    const options = list.map(
      (j) =>
        new Option(
          j.country + " / " + j.industry + " · " + stateNames[j.status],
          j.id,
        ),
    );
    el("history").replaceChildren(...options);
    if (!run && list[0]) run = list[0].id;
    el("history").value = run;
    el("empty").hidden = !!run;
    el("detail").hidden = !run || current?.job.id !== run;
    if (!run) return;
    selected = run;
    const id = run,
      requestRevision = batchRevision,
      data = await api("runs/" + id);
    if (id !== run) return;
    detailRead = true;
    if(requestRevision!==batchRevision && current?.job.id===id)data.contactBatch=current.contactBatch;
    const showLogs = !el("logs").hidden;
    const watchProgress = data.job.status === "running" || data.contactBatch?.status === "running";
    if (watchProgress && recentActivity?.id === id) data.researchActivity = recentActivity.rows;
    current = data;
    elapsedObservedAt = performance.now();
    el("task-id").textContent = data.job.id;
    renderElapsed();
    el("task-number").hidden = !data.job.id;
    el("detail").hidden = false;
    lastUpdated = Date.now();
    el("connection").hidden = true;
    el("cancel").hidden=!active(data.job);
    paint();
    if (showLogs || (watchProgress && (recentActivity?.id !== id || Date.now() - recentActivity.at >= 10000))) {
      const rows = await api("runs/" + id + "/log").catch(() => null);
      if (!rows || id !== run) return;
      if (watchProgress) {
        recentActivity = { id, at: Date.now(), rows };
        data.researchActivity = rows;
        paint();
      }
      if (!showLogs) return;
      el("logs").replaceChildren(
        ...rows.map((x) =>
          text(
            "p",
            new Date(Number(x.time)).toLocaleTimeString() +
              " · " +
              x.kind +
              " · " +
              x.detail,
          ),
        ),
      );
    }
  } catch (e) {
    if (!detailRead && selected === run) {
      el("connection").textContent = lastUpdated ? "连接中断，最后更新于 " + dateTime(lastUpdated) : "连接中断，等待重新连接";
      el("connection").hidden = false;

      return;
    }
    throw e;
  } finally {
    refreshing = false;
    if (selected !== run) void refresh().catch(fail);
  }
}
window.submitNative=async (country,industry,target)=>{
  if(window.nativeSubmitting)return;
  window.nativeSubmitting=true;
  try {const result=await api("runs",{country,industry,target});selectRun(result.id);await refresh()}
  catch(e){fail(e)}finally{window.nativeSubmitting=false}
};
el("history").onchange = () => {
  selectRun(el("history").value);
  refresh().catch(fail);
};
el("cancel").onclick = () => {
  if (confirm("结束本次任务并保留已保存结果？"))
    api("runs/" + run + "/cancel", {})
      .then(refresh)
      .catch(fail);
};
el("log").onclick = () => {
  el("logs").hidden = !el("logs").hidden;
  refresh().catch(fail);
};
const archiveFilters = el("archive-filters");
let offset = 0, pageSize = 30, lookupVersion = 0, archiveRows = [], renderedFilters = {}, archivedRuns, lastArchiveFilters;
function archiveOptions(name, values, label) {
  const select = archiveFilters.elements.namedItem(name);
  const selected = select.value;
  if ([...select.options].slice(1).map(option => option.value).join("\n") === values.join("\n")) return;
  select.replaceChildren(new Option(label,""), ...values.map(value => new Option(value,value)));
  if (values.includes(selected)) select.value = selected;
}
// An active worker may be completing a run while the site serves the new frontend.
// Use the existing read-only task API until the server can load the new library route.
async function libraryData(query) {
  const data = await api("library?" + query);
  if (data.pageSize) return data;
  archivedRuns ??= (async () => {
    const jobs = await api("runs");
    return (await Promise.all(jobs.map(job => api("runs/" + job.id)))).flatMap(({job,cards}) =>
      cards.map(company => ({
        run:job.id, created:job.created,
        company:{...company, country:company.country || job.country, industry:company.industry || job.industry},
      })));
  })().catch(error => { archivedRuns = undefined; throw error; });
  const all = await archivedRuns;
  const fold = value => String(value ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().trim();
  const filters = Object.fromEntries(["name","country","city","industry"].map(key => [key,fold(query.get(key))]));
  const hits = all.filter(({company:c}) =>
    [c.name,...(c.alternateNames || []),...(c.brandNames||[]),...(c.groupRelations||[]),...(c.signingNotes||[]),c.registeredName,c.registrationId].some(name=>fold(name).includes(filters.name)) &&
    (!filters.country || fold(c.country) === filters.country) &&
    (!filters.industry || fold(c.industry) === filters.industry) &&
    fold([c.city,c.region,c.state,c.province,c.address,...c.sites].join(" ")).includes(filters.city));
  const start = Math.min(Number(query.get("offset")), Math.floor(Math.max(0,hits.length-1) / pageSize) * pageSize);
  const choices = field => [...new Set(all.map(({company}) => company[field]).filter(Boolean))].sort();
  return { rows:hits.slice(start,start+pageSize), total:hits.length, offset:start, pageSize,
    countries:choices("country"), industries:choices("industry") };
}
async function loadLibrary() {
  const seq = ++lookupVersion;
  const query = new URLSearchParams(new FormData(archiveFilters));
  lastArchiveFilters = query.toString();
  query.set("offset", String(offset));
  el("library-rows").hidden = true;
  el("library-count").textContent = "正在筛选…";
  el("prev").parentElement.hidden = true;
  el("prev").disabled = true;
  el("next").disabled = true;
  try {
    const data = await libraryData(query);
    if (seq !== lookupVersion) return;
    archiveOptions("country", data.countries, "全部国家");
    archiveOptions("industry", data.industries, "全部行业");
    offset = data.offset;
    pageSize = data.pageSize;
    archiveRows = data.rows;
    renderedFilters = Object.fromEntries(query);
    window.renderLibrary?.(archiveRows, renderedFilters);
    el("library-rows").hidden = !archiveRows.length;
    el("library-count").textContent = data.total
      ? `共 ${data.total} 条档案 · 显示 ${offset + 1}–${offset + archiveRows.length} 条`
      : [...query].some(([key,value]) => key !== "offset" && value.trim()) ? "没有匹配的档案。" : "还没有客户档案。";
    el("prev").disabled = offset === 0;
    el("next").disabled = offset + archiveRows.length >= data.total;
    el("prev").parentElement.hidden = data.total <= pageSize;
  } catch {
    if (seq === lookupVersion) el("library-count").textContent = "档案暂时无法加载，请刷新页面重试。";
  }
}
function searchArchive() {
  offset = 0;
  void loadLibrary();
}
function onFilterEdit() {
  if (new URLSearchParams(new FormData(archiveFilters)).toString() !== lastArchiveFilters) searchArchive();
}
archiveFilters.addEventListener("input", onFilterEdit);
archiveFilters.addEventListener("compositionend", onFilterEdit);
archiveFilters.addEventListener("change", onFilterEdit);
archiveFilters.addEventListener("reset", () => setTimeout(searchArchive, 0));
archiveFilters.addEventListener("submit", event => { event.preventDefault(); searchArchive(); });
window.addEventListener("delivery-ready", () => window.renderLibrary(archiveRows, renderedFilters));
el("prev").onclick = () => {
  offset = Math.max(0, offset - pageSize);
  void loadLibrary();
};
el("next").onclick = () => {
  offset += pageSize;
  void loadLibrary();
};
window.addEventListener("hashchange", show);
show();
api("health")
  .then((h) => {
    el("health").textContent = "● 执行器在线";
    if (h.legacy) {
      el("legacy").href = h.legacy+"/?classic=1";
      el("legacy").hidden = false;
    }
  })
  .catch(fail);
refresh().catch(fail);
setInterval(() => {
  if (!document.hidden && current?.job.status === "running") renderElapsed();
}, 1000);
setInterval(() => {
  if (!document.hidden) refresh().catch(fail);
}, 3000);
