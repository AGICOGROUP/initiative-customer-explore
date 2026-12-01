"use client";
import { useEffect, useState, useRef } from "react";
import { customerGrade } from "../src/customer-grade";
import { disclosedDossier, disclosureLabel } from "../src/disclosures";
import {
  contactNeedsVerification,
  contactPriority,
  dossierPeople,
  pendingContactLabel,
  profileTags,
  recentOperatingFact,
} from "../src/dossier-presentation";
import type { Dossier } from "../src/domain";
import { researchProgress } from "../src/research-progress";
type Row = {
  id: string;
  dossier: any;
  relation: string;
  created_at: string;
  run_id: string;
  profile?: { product: string; type: string };
};
const statuses: Record<string, string> = {
  queued: "等待领取",
  running: "调查中",
  completed: "已完成",
  partial: "部分完成",
  failed: "执行失败",
  cancelled: "已取消",
};
const displayExecutionText = (value: string) =>
  value
    .replace(/codex\s*调查中/gi, "系统挖掘中")
    .replace(/codex[ \t]*(?=[\u3400-\u9fff])|codex/gi, "执行器");
async function api(url: string, body?: unknown, signal?: AbortSignal) {
  const r = await fetch("/api/" + url, {
    signal,
    ...(body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}),
  });
  const d = await r.json();
  if (!r.ok) throw Object.assign(Error(d.error), { status: r.status });
  return d;
}
const stamp = (date: string) => new Date(date).toLocaleString("zh-CN");
const completionStamp = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
function taskDuration(created: string, finished: string) {
  const elapsed = Math.floor(
    (Date.parse(finished) - Date.parse(created)) / 1000,
  );
  if (!Number.isFinite(elapsed) || elapsed < 0) return "暂无记录";
  const hours = Math.floor(elapsed / 3600);
  const minutes = Math.floor((elapsed % 3600) / 60);
  return `${hours ? hours + " 小时 " : ""}${hours || minutes ? minutes + " 分 " : ""}${elapsed % 60} 秒`;
}
const newRequestKey = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (value) =>
    value.toString(16).padStart(2, "0"),
  ).join("");

function Link({ url, label }: { url: string; label?: string }) {
  return /^https?:\/\//i.test(url) ? (
    <a href={url} target="_blank" rel="noreferrer">
      {label || url} ↗
    </a>
  ) : (
    <span>{label ? "无可用来源链接" : "未找到已核实官网"}</span>
  );
}
export default function Home() {
  const [tab, setTab] = useState("overview"),
    [runs, setRuns] = useState<any[]>([]),
    [cards, setCards] = useState<Row[]>([]),
    [selected, setSelected] = useState(""),
    [result, setResult] = useState<any>(null),
    [detail, setDetail] = useState<Row | null>(null),
    [stats, setStats] = useState<any>({}),
    [error, setError] = useState(""),
    [health, setHealth] = useState<any>(null),
    [requiresLogin, setRequiresLogin] = useState(false),
    [password, setPassword] = useState(""),
    [query, setQuery] = useState(""),
    [grade, setGrade] = useState(""),
    [busy, setBusy] = useState(false);
  const lastSubmission = useRef<{ key: string; input: string } | null>(null);
  const currentTab = useRef(tab);
  const selectedResume = runs.find(run => run.id === selected)?.resume_count ?? 0;
  const [form, setForm] = useState({
    country: "",
    type: "",
    product: "混凝土搅拌站成套设备",
    notes: "",
    mode: "discover",
    target: "100",
    minutes: 120,
  });
  function openRun(id: string) {
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("run", id);
    else url.searchParams.delete("run");
    window.history.replaceState(null, "", url);
    currentTab.current = "tasks";
    setSelected(id);
    setTab("tasks");
    setDetail(null);
  }
  async function refresh() {
    try {
      const h = await api("health");
      setHealth(h);
      setRequiresLogin(false);
      const view = currentTab.current;
      const [r, c, s] = await Promise.all([
        api("runs?summary=1"),
        view === "overview" || view === "library" ? api("customers") : null,
        view === "overview" ? api("stats") : null,
      ]);
      setRuns(r);
      if (c) setCards(c);
      if (s) setStats(s);
    } catch (e) {
      if (e instanceof Error && "status" in e && e.status === 401) {
        setHealth(null);
        setRequiresLogin(true);
        return;
      }
      setError(String(e));
    }
  }
  useEffect(() => {
    const id = new URL(window.location.href).searchParams.get("run");
    if (id && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id))
      openRun(id);
    refresh();
    const timer = setInterval(refresh, 5000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    currentTab.current = tab;
    if (tab === "library") void refresh();
  }, [tab]);
  useEffect(() => {
    setResult(null);
    if (!selected) return;
    const controller = new AbortController();
    const { signal } = controller;
    const endpoint = "runs/" + selected;
    let snapshot: any;
    let loadSnapshot = true;
    let lastError = "";
    let timer: ReturnType<typeof setTimeout>;
    async function refreshRun() {
      let delay = 3000;
      try {
        const data = await api(
          loadSnapshot ? endpoint : endpoint + "?after=" + encodeURIComponent(snapshot.cursor),
          undefined,
          signal,
        );
        if (signal.aborted) return;
        if (data.run.id !== selected) throw Error("任务编号与回执不一致");
        if (lastError) {
          const recovered = lastError;
          setError((value) => value === recovered ? "" : value);
          lastError = "";
        }
        if (loadSnapshot) {
          snapshot = data;
          setResult(snapshot);
          loadSnapshot = false;
          if (!["queued", "running"].includes(data.run.status)) return;
        } else if (data.final) {
          loadSnapshot = true;
          delay = 0;
        } else {
          let newest = BigInt(snapshot.cursor);
          const incoming = data.events.filter((event: { id: string | number; run_id: string }) => {
            const id = BigInt(event.id);
            if (event.run_id !== selected || id <= newest) return false;
            newest = id;
            return true;
          });
          const events = incoming.length ? [...snapshot.events, ...incoming] : snapshot.events;
          const cards = data.cards?.length
            ? [...new Map<string, Row>([...snapshot.cards, ...data.cards].map((card: Row) =>
                [card.id, card],
              )).values()]
            : snapshot.cards;
          const changed = events !== snapshot.events || cards !== snapshot.cards;
          if (changed || Object.entries(data.run).some(([key, value]) => snapshot.run[key] !== value)) {
            snapshot = {
              ...snapshot,
              run: { ...snapshot.run, ...data.run },
              cursor: newest.toString(),
              events,
              cards,
              progress: changed ? researchProgress(events, cards) : snapshot.progress,
            };
            setResult(snapshot);
          }
          if (data.more) delay = 0;
        }
      } catch (e) {
        if (signal.aborted) return;
        if (e && typeof e === "object" && "status" in e && e.status === 409 && !loadSnapshot) {
          loadSnapshot = true;
          delay = 0;
        } else {
          lastError = String(e);
          setError(lastError);
        }
      }
      timer = setTimeout(refreshRun, delay);
    }
    void refreshRun();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [selected, selectedResume]);
  const selectedResult = result?.run.id === selected ? result : null;
  const isInterrupted =
    health?.remote &&
    health.runnerOnline === false &&
    selectedResult?.run.status === "running";
  const isDigging =
    !isInterrupted &&
    selectedResult?.run.status === "running" &&
    !["已领取", "回传中"].includes(selectedResult.run.stage);
  const hasFinished = ["completed", "partial"].includes(
    selectedResult?.run.status,
  );
  const taskEndedAt = hasFinished
    ? (selectedResult.events.findLast(
        (event: { kind: string }) => event.kind === "finish",
      )?.created_at ?? selectedResult.run.updated_at)
    : undefined;
  const hasStarted =
    selectedResult?.run.status === "running" &&
    selectedResult.run.stage !== "已领取";
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const values = { ...form, target: Number(form.target || "100") };
      const input = JSON.stringify(values);
      if (lastSubmission.current?.input !== input)
        lastSubmission.current = { key: newRequestKey(), input };
      const r = await api("runs", {
        key: lastSubmission.current.key,
        input: values,
      });
      lastSubmission.current = null;
      openRun(r.id);
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const shown = (
    selected && tab === "tasks" ? selectedResult?.cards || [] : cards
  ).filter(
    (c: Row) =>
      (!query ||
        JSON.stringify(c.dossier)
          .toLowerCase()
          .includes(query.toLowerCase())) &&
      (!grade || customerGrade(c.dossier) === grade),
  );
  const field = (key: string, label: string, value: unknown) => (
    <section className="detail-field" key={key}>
      <h3>{label}</h3>
      <p>{String(value || "尚未查明")}</p>
    </section>
  );
  const detailDossier = detail ? disclosedDossier(detail.dossier) : undefined;
  const detailPeople = detailDossier ? dossierPeople(detailDossier) : [];
  const detailDisclosures = detailDossier?.disclosures ?? [];
  const detailWebsiteDisclosure = !detail?.dossier.website && detailDisclosures.find(item =>
    ["website", "brandWebsite"].includes(item.field) && item.value === detailDossier?.website);
  const detailPurchase: Dossier["purchaseAssessment"] = detail?.dossier.purchaseAssessment;
  const detailProjects: NonNullable<Dossier["projectSignals"]> = detail?.dossier.projectSignals ?? [];
  const detailPendingProjects: NonNullable<Dossier["unverifiedProjectSignals"]> =
    detail?.dossier.unverifiedProjectSignals ?? [];
  const detailActivity = detail && recentOperatingFact(detail.dossier);
  const detailContacts: Dossier["contacts"] = detailDossier?.contacts ?? [];
  const pendingContacts: Dossier["contacts"] = [
    ...(detail?.dossier.unverifiedContacts ?? []),
    ...detailContacts.filter(contactNeedsVerification),
  ];
  return (
    <div className="shell">
      <aside>
        <div className="brand">
          <b>
            AGICO<span> / RESEARCH</span>
          </b>
          <small>客户研究工作台</small>
        </div>
        <nav>
          {[
            ["overview", "工作概览"],
            ["new", "发起深度调查"],
            ["tasks", "任务与交付"],
            ["library", "客户档案库"],
          ].map(([id, label], i) => (
            <button
              key={id}
              className={tab === id ? "active" : ""}
              onClick={() => {
                setTab(id);
                setDetail(null);
              }}
            >
              <span>0{i + 1}</span>
              {label}
            </button>
          ))}
        </nav>
        <div className="aside-foot">
          <i /> 持久任务 · 来源可追溯<p>聚焦客户发现与深度调查</p>
          <small>FIRST EDITION / 0.1</small>
        </div>
      </aside>
      <main>
        <header className={tab === "tasks" ? "task-header" : undefined}>
          <div>
            <small>AGICO INTELLIGENCE</small>
            <h1>
              {
                {
                  overview: "从线索，到值得开发的客户",
                  new: "定义本次研究方向",
                  tasks: "主动式深度客户挖掘系统",
                  library: "持续积累的企业档案",
                }[tab]
              }
            </h1>
          </div>
          <span className="status">
            ●{" "}
            {health?.remote
              ? health.runnerOnline
                ? "执行器在线"
                : "等待执行器上线"
              : health
                ? "工作台在线"
                : "连接中"}
          </span>
        </header>
        {error && (
          <div role="alert" className="error">
            {displayExecutionText(error)}
            <button onClick={() => setError("")}>关闭</button>
          </div>
        )}
        {requiresLogin && (
          <form
            className="panel login"
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                await api("session", { password });
                setError("");
                await refresh();
              } catch (e) {
                setError(String(e));
              }
            }}
          >
            <h2>登录工作台</h2>
            <label>
              访问密码
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
            <button>登录</button>
          </form>
        )}
        {health && tab === "overview" && (
          <>
            <div className="hero">
              <div>
                <small>DEEP RESEARCH / VERIFIED SOURCES</small>
                <h2>
                  研究每一家企业，
                  <br />
                  留下可核查的判断。
                </h2>
                <p>
                  按画像发现企业、追查相关业务与项目，整理联系人和开发依据。
                </p>
                <button onClick={() => setTab("new")}>
                  发起一轮调查 <span>↗</span>
                </button>
              </div>
              <div className="hero-number">
                <strong>{cards.length.toString().padStart(2, "0")}</strong>
                <span>已保存企业档案</span>
              </div>
            </div>
            <div className="metrics">
              {[
                ["今日首次入库", stats.new_companies],
                ["今日研究企业", stats.researched],
                ["今日发起任务", stats.tasks],
                ["当前运行", runs.filter((r) => r.status === "running").length],
              ].map(([l, n]) => (
                <div key={String(l)}>
                  <span>{l}</span>
                  <strong>{n ?? 0}</strong>
                </div>
              ))}
            </div>
            <section className="panel">
              <div className="section-head">
                <h2>最近研究任务</h2>
                <button className="text" onClick={() => setTab("tasks")}>
                  查看全部 →
                </button>
              </div>
              {runs.length ? (
                runs.slice(0, 5).map((r) => (
                  <button
                    className="task-row"
                    key={r.id}
                    onClick={() => openRun(r.id)}
                  >
                    <div>
                      <b>
                        {r.input.country} · {r.input.type || "按产品分析客群"}
                      </b>
                      <small>{stamp(r.created_at)}</small>
                    </div>
                    <span className="tag">{statuses[r.status]}</span>
                    <span>→</span>
                  </button>
                ))
              ) : (
                <div className="empty">
                  还没有研究任务。设定一个市场和客群，开始建立第一份档案。
                </div>
              )}
            </section>
          </>
        )}
        {health && tab === "new" && (
          <form className="panel form" onSubmit={submit}>
            <div className="section-head">
              <h2>客户画像与研究范围</h2>
              <span className="muted">一次提交，后台持续执行</span>
            </div>
            <div className="grid-two">
              {[
                [
                  "country",
                  "目标国家 / 地区（必填）",
                  "例如：印度西部，按经营地点筛选",
                ],
                ["type", "目标客户类型（非必填）", "例如商混企业、施工承包商"],
                ["product", "设备 / 产品（必填）", "填写设备名称或产品用途"],
              ].map(([key, label, placeholder]) => (
                <label key={key}>
                  {label}
                  <input
                    required={key !== "type"}
                    value={(form as any)[key]}
                    placeholder={placeholder}
                    onChange={(e) =>
                      setForm({ ...form, [key]: e.target.value })
                    }
                  />
                </label>
              ))}
              <label>
                任务方式
                <select
                  value={form.mode}
                  onChange={(e) => setForm({ ...form, mode: e.target.value })}
                >
                  <option value="discover">发现新客户</option>
                  <option value="refresh">补全 / 更新已有档案</option>
                </select>
              </label>
              <label>
                期望深查企业数
                <input
                  type="number"
                  min="1"
                  max="200"
                  value={form.target}
                  onChange={(e) => setForm({ ...form, target: e.target.value })}
                />
              </label>
              <label>
                本轮时间上限
                <select
                  value={form.minutes}
                  onChange={(e) =>
                    setForm({ ...form, minutes: Number(e.target.value) })
                  }
                >
                  {[1, 2, 3, 4, 5, 6, 7, 8].map((hours) => (
                    <option key={hours} value={hours * 60}>
                      {hours} 小时
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label>
              补充条件、排除项或指定企业（非必填）
              <textarea
                rows={5}
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
                placeholder="说明总部/经营地/项目地，以及优先条件、排除条件。不要提供未经确认的公司能力。"
              />
            </label>
            <div className="notice">
              仅使用公开资料调查；事实、推断与缺口分别保存。数量为目标，实际结果受来源和预算影响。
            </div>
            <button
              disabled={busy || health.role === "viewer"}
              formNoValidate={runs.some((run) =>
                ["queued", "running"].includes(run.status),
              )}
            >
              {busy ? "正在提交…" : "开始挖掘"}
            </button>
          </form>
        )}
        {health && tab === "tasks" && (
          <>
            <div className="task-picker">
              <select
                aria-label="选择任务"
                value={selected}
                onChange={(e) => openRun(e.target.value)}
              >
                <option value="">选择任务查看交付</option>
                {runs.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.input.country} / {r.input.type || "按产品分析客群"} ·{" "}
                    {statuses[r.status]}
                  </option>
                ))}
              </select>
              {selectedResult &&
                (hasStarted || hasFinished || isInterrupted) && (
                  <div
                    className="task-state"
                    data-state={hasFinished ? "finished" : "running"}
                  >
                    {(hasFinished || isInterrupted) && (
                      <span className="task-state-dot" aria-hidden="true" />
                    )}
                    <strong className="task-state-label">
                      {hasFinished
                        ? "任务已完成"
                        : isInterrupted
                          ? "执行中断"
                          : "执行中"}
                      {!hasFinished && !isInterrupted && (
                        <span className="task-state-dots" aria-hidden="true">
                          <span />
                          <span />
                          <span />
                        </span>
                      )}
                    </strong>
                    {selectedResult.run.status === "partial" && (
                      <span className="task-state-detail">部分结果</span>
                    )}
                  </div>
                )}
            </div>
            {selectedResult && (
              <section className="panel">
                <div className="section-head">
                  <div>
                    <small>{result.run.id}</small>
                    <h2>
                      {result.run.input.country} ·{" "}
                      {isInterrupted ? (
                        "等待恢复"
                      ) : isDigging ? (
                        <>
                          系统挖掘中
                          <span className="digging-dots" aria-hidden="true">
                            <span>.</span>
                            <span>.</span>
                            <span>.</span>
                          </span>
                        </>
                      ) : ["queued", "running"].includes(result.run.status) ? (
                        result.run.status === "queued" ? (
                          "等待领取"
                        ) : (
                          displayExecutionText(result.run.stage)
                        )
                      ) : (
                        statuses[result.run.status]
                      )}
                    </h2>
                  </div>
                </div>
                <div role="status">
                  {hasFinished && (
                    <div className="task-delivery-notice">
                      <div>
                        <strong>
                          {result.run.status === "completed"
                            ? "任务已完成"
                            : "任务已结束 · 部分完成"}
                        </strong>
                        <span>
                          {result.cards.length > 0
                            ? `已生成 ${result.cards.length} 张客户卡片`
                            : "本次暂无客户卡片"}
                        </span>
                      </div>
                      {result.cards.length > 0 && (
                        <a href="#task-cards">查看客户卡片 ↓</a>
                      )}
                    </div>
                  )}
                </div>
                {taskEndedAt && Number.isFinite(Date.parse(taskEndedAt)) && (
                  <p className="note">
                    任务用时 {taskDuration(result.run.created_at, taskEndedAt)}
                    {" · "}任务结束时间{" "}
                    <time dateTime={taskEndedAt}>
                      {completionStamp.format(new Date(taskEndedAt))}
                    </time>
                    {"（北京时间）"}
                  </p>
                )}
                <p className="note">
                  {result.run.input.type || "按产品分析客群"} ·{" "}
                  {result.run.input.product} · 目标 {result.run.input.target} 家
                  {result.run.input.notes && <> · {result.run.input.notes}</>}
                </p>
                {result.progress && (
                  <p className="note" aria-live="polite">
                    已发现 {result.progress.discovered ?? "—"} 家{" · "}已建档{" "}
                    {result.progress.saved} 家{" · "}首轮交卷{" "}
                    {result.progress.firstSubmitted ?? "—"} 家{" · "}二轮完成{" "}
                    {result.progress.secondCompleted ?? "—"} 家{" · "}更新于{" "}
                    {stamp(result.run.updated_at)}
                  </p>
                )}
                {result.progress && result.cards.length > 0 && (
                  <p className="note">去重计入目标 {result.progress.eligible}/{result.run.input.target} 家
                    {" · "}已匹配 {result.progress.matched} 家{" · "}首轮筛除 {result.progress.excludedAfterFirst} 家
                    {" · "}建档后排除 {result.progress.excludedInDossiers} 家
                    {" · "}档案重复差额 {result.progress.duplicatesInDossiers} 家
                  </p>
                )}
                {result.progress && result.cards.length > 0 && (
                  <p className="note">
                    档案证据有缺口 {result.progress.evidence.dossiersWithGaps}{" "}
                    家{" · "}暂无可展示官网 {result.progress.evidence.websiteMissing} 家
                    （独立核实 {result.progress.evidence.websiteIndependentlyVerified} 家）
                    {" · "}暂无可展示个人直联 {result.progress.evidence.noDirectContact} 家
                    （独立核实 {result.cards.length - result.progress.evidence.noVerifiedDirectContact} 家）
                  </p>
                )}
                {result.progress?.secondInterrupted?.map(
                  (item: { company: string; reason: string }) => (
                    <p className="note" key={item.company}>
                      二轮未完成 · {item.company} ·{" "}
                      {displayExecutionText(item.reason)}
                    </p>
                  ),
                )}
                <p>
                  {isInterrupted
                    ? "执行器已离线。已入库资料仍保留，等待执行器恢复。"
                    : displayExecutionText(
                        (result.run.summary || "").replace(
                          /深查完成且匹配\s*\d+\s*家。?/g,
                          "",
                        ),
                      ) ||
                      (result.run.status === "queued"
                        ? runs.some(
                            (run) =>
                              run.id !== selected && run.status === "running",
                          )
                          ? "执行器正在处理另一项任务，本任务排队中。领取后会显示执行记录。"
                          : "任务已保存，等待执行器领取。领取后会显示执行记录。"
                        : "关闭页面后可通过本次链接继续查看。")}
                </p>
                <div className="actions">
                  <button
                    className="secondary"
                    disabled={health.role === "viewer"}
                    onClick={async () => {
                      try {
                        if (["queued", "running"].includes(result.run.status))
                          await api("runs/" + selected + "/cancel", {});
                        else {
                          const r = await api(
                            "runs/" + selected + "/continue",
                            { key: newRequestKey() },
                          );
                          openRun(r.id);
                        }
                        await refresh();
                      } catch (e) {
                        setError(String(e));
                      }
                    }}
                  >
                    {["queued", "running"].includes(result.run.status)
                      ? "取消任务"
                      : "继续调查"}
                  </button>
                  {result.excelReady && (
                    <a href={`/api/runs/${selected}/excel`}>下载本次 Excel ↓</a>
                  )}
                  {(!health.remote || result.cards.length > 0) && (
                    <a href={"/api/export?run=" + selected}>导出本次 CSV ↗</a>
                  )}
                </div>
                <details>
                  <summary>实际执行记录（{result.events.length}）</summary>
                  <div className="events">
                    {result.events.map((e: any) => (
                      <div key={e.id}>
                        <small>
                          {stamp(e.created_at)} /{" "}
                          {e.kind === "codex"
                            ? "执行器回执"
                            : displayExecutionText(e.kind)}
                        </small>
                        <p>{displayExecutionText(e.message)}</p>
                      </div>
                    ))}
                  </div>
                </details>
              </section>
            )}
          </>
        )}
        {health && (tab === "library" || (tab === "tasks" && selected)) && (
          <>
            <div className="section-head">
              <h2 id={tab === "tasks" ? "task-cards" : undefined}>
                {tab === "tasks" ? "本次客户卡片" : "企业档案"}{" "}
                <small>{shown.length}</small>
              </h2>
              <div className="customer-exports">
                {tab === "tasks" && selectedResult?.excelReady && (
                  <a
                    className="secondary excel-export"
                    href={`/api/runs/${selected}/excel`}
                  >
                    导出 Excel
                  </a>
                )}
                <a
                  href={
                    "/api/export?" +
                    new URLSearchParams({
                      run: tab === "tasks" ? selected : "",
                      q: query,
                      grade,
                    }).toString()
                  }
                >
                  导出 CSV ↗
                </a>
              </div>
            </div>
            <div className="filters">
              <input
                aria-label="检索客户"
                placeholder="搜索公司、地区、角色或标签"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <select
                aria-label="客户等级"
                value={grade}
                onChange={(e) => setGrade(e.target.value)}
              >
                <option value="">全部企业初评</option>
                {["AA", "A", "B", "C", "C1", "未评级"].map((g) => (
                  <option key={g}>{g}</option>
                ))}
              </select>
            </div>
            <div className={tab === "tasks" ? "cards task-cards" : "cards"}>
              {shown.map((c: Row) => {
                const d = disclosedDossier(c.dossier);
                const siteDisclosure = !c.dossier.website && d.disclosures?.find(item =>
                  ["website", "brandWebsite"].includes(item.field) && item.value === d.website);
                const gradeLabel = customerGrade(d);
                const hasEvidenceGap = d.depth !== "complete" || d.gaps.length > 0 ||
                  d.fieldAudit?.some((item) => !["已核实", "来源已披露"].includes(item.status));
                const contacts: Dossier["contacts"] = d.contacts;
                const keyContact = dossierPeople(d)[0];
                const contactText = keyContact
                  ? [keyContact.name, keyContact.role || "职位待核实"].join(
                      " · ",
                    )
                  : "暂未核实";
                const activityFact = recentOperatingFact(d);
                const channel = contacts
                  .filter(
                    (c) =>
                      c.kind !== "person" &&
                      c.channel &&
                      !contactNeedsVerification(c) &&
                      contactPriority(c) < 3,
                  )
                  .sort((a, b) => contactPriority(a) - contactPriority(b))[0];
                if (tab === "tasks") {
                  const region = `${d.country} / ${d.city || "城市待核实"}`;
                  const summary = (
                    d.business ||
                    d.fit ||
                    "业务情况待核实"
                  ).replace(/\[([^\]]+)\]\(https?:\/\/[^)\s]+\)/g, "$1");
                  const tags = profileTags(d.tags).slice(0, 5);
                  return (
                    <article className="customer task-customer" key={c.id}>
                      <span
                        className="task-customer-grade"
                        data-grade={gradeLabel}
                        title={`${d.enterpriseRating ? "企业初评" : "历史等级"} ${gradeLabel}`}
                      >
                        {gradeLabel}
                      </span>
                      <div className="task-customer-body">
                        <div className="task-customer-identity">
                          <h2 title={d.name}>{d.name}</h2>
                          <small title={region}>{region}</small>
                        </div>
                        <div className="tags">
                          <span className="tag">
                            {d.match === "matched" ? "业务匹配" : "待核实"}
                          </span>
                          <span className="tag">
                            {hasEvidenceGap ? "档案证据有缺口" : "档案无已记录缺口"}
                          </span>
                        </div>
                        <span className="score">
                          {(d.projectRating ? d.purchaseAssessment?.score : d.score) ?? "—"}
                          <small>/ 9</small>
                        </span>
                        <button
                          className="text"
                          onClick={() => setDetail(c)}
                          aria-label={`完整档案 · ${d.name}`}
                        >
                          完整档案 →
                        </button>
                        <div className="task-customer-preview">
                          {tags.length > 0 && (
                            <div className="tags task-customer-profile-tags">
                              {tags.map((tag) => (
                                <span key={tag} className="tag">
                                  {tag}
                                </span>
                              ))}
                            </div>
                          )}
                          <p>{summary}</p>
                          <div className="task-customer-channels">
                            <span>
                              <b>官网</b> <Link url={d.website} />
                              {siteDisclosure && <> · {disclosureLabel(siteDisclosure)}</>}
                            </span>
                            {d.addresses[0] && (
                              <span><b>地址</b> {d.addresses[0].address}
                                {d.addresses[0].type.startsWith("来源已披露") && " · 来源已披露"}
                              </span>
                            )}
                            <span>
                              <b>联系</b>{" "}
                              {channel
                                ? [channel.role, channel.channel]
                                    .filter(Boolean)
                                    .join(" · ") + (channel.status.startsWith("来源已披露") ? " · 来源已披露" : "")
                                : "暂无已核实的业务联系渠道"}
                            </span>
                            <span>
                              <b>关键联系人</b> {contactText}
                              {keyContact?.channels.some(item => item.status.startsWith("来源已披露")) && " · 直联由来源披露"}
                              {keyContact && !keyContact.channels.length
                                ? " · 无已核实直联"
                                : ""}
                            </span>
                            <span>
                              <b>经营活跃</b>{" "}
                              {activityFact
                                ? `活跃 · ${activityFact.eventDate}`
                                : "未核到近期经营证据"}
                            </span>
                          </div>
                        </div>
                      </div>
                    </article>
                  );
                }
                return (
                  <article className="customer" key={c.id}>
                    <div className="section-head">
                      <small>
                        {d.country} / {d.city || "城市待核实"}
                      </small>
                      <span className="score">
                        {(d.projectRating ? d.purchaseAssessment?.score : d.score) ?? "—"}
                        <small>/ 9</small>
                      </span>
                    </div>
                    <h2>{d.name}</h2>
                    <div className="tags">
                      <span className="tag">{gradeLabel}</span>
                      <span className="tag">
                        {d.match === "matched" ? "业务匹配" : "待核实"}
                      </span>
                      <span className="tag">
                        {hasEvidenceGap ? "档案证据有缺口" : "档案无已记录缺口"}
                      </span>
                    </div>
                    <p>
                      {d.fit}
                      <br />
                      <small>
                        评价用途：{c.profile?.product || "查看来源任务"} ·{" "}
                        {c.profile?.type}
                      </small>
                    </p>
                    <dl>
                      <dt>地址</dt>
                      <dd>
                        {d.addresses[0]?.address || "已查未找到 / 详见缺口"}
                      </dd>
                      <dt>网站</dt>
                      <dd>
                        <Link url={d.website} />
                      </dd>
                      <dt>体量</dt>
                      <dd>{d.size || "待核实"}</dd>
                      <dt>活跃</dt>
                      <dd>
                        {activityFact
                          ? `活跃 · ${activityFact.claim}（${activityFact.eventDate}）`
                          : "未核到近期经营证据"}
                      </dd>
                      <dt>联系</dt>
                      <dd>
                        {channel
                          ? [channel.role, channel.channel]
                              .filter(Boolean)
                              .join(" · ")
                          : "暂无已核实的业务联系渠道"}
                      </dd>
                      <dt>关键联系人</dt>
                      <dd>{contactText}</dd>
                    </dl>
                    <div className="card-foot">
                      <small>
                        {c.relation} · {stamp(c.created_at)}
                      </small>
                      <button className="text" onClick={() => setDetail(c)}>
                        完整档案 →
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
            {!shown.length && (
              <div className="empty panel">
                {health.remote
                  ? "当前没有可展示的客户卡片。执行器回传后，结果会显示在这里。"
                  : "暂无已保存的客户卡片。研究结果会在调查及证据核对后逐家出现。"}
              </div>
            )}
          </>
        )}
        {detail && (
          <div className="modal-backdrop" onClick={() => setDetail(null)}>
            <section
              role="dialog"
              aria-modal="true"
              aria-label="客户完整档案"
              className="modal"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                className="close secondary"
                onClick={() => setDetail(null)}
              >
                关闭 ×
              </button>
              <small>COMPANY DOSSIER / {detail.id}</small>
              <h1>{detail.dossier.name}</h1>
              <p>
                官网 <Link url={detailDossier?.website ?? ""} />
                {detailWebsiteDisclosure && <> · {disclosureLabel(detailWebsiteDisclosure)}</>}
                {detailDossier?.website &&
                  detailDossier.websiteEvidence?.sourceUrl && (
                    <>
                      {" "}
                      ·{" "}
                      <Link
                        url={detailDossier.websiteEvidence.sourceUrl}
                        label={detailWebsiteDisclosure ? "披露原文" : "官网归属依据"}
                      />
                    </>
                  )}
                <br />
                <small>
                  {detail.relation} · {stamp(detail.created_at)} ·{" "}
                  {detail.profile?.product || "查看来源任务"} ·{" "}
                  {detail.profile?.type}
                </small>
              </p>
              {detailDossier?.otherWebsites?.map(item => (
                <p key={item.url}>同法人其他已核网站 <Link url={item.url} />{" "}
                  <Link url={item.sourceUrl} label="出处" />
                </p>
              ))}
              <div className="tags">
                <span className="tag">{detail.dossier.enterpriseRating ? "企业初评 " : ""}{customerGrade(detail.dossier)}</span>
                {profileTags(detail.dossier.tags).map((t) => (
                  <span className="tag" key={t}>
                    {t}
                  </span>
                ))}
              </div>
              {[
                ["business", "业务"],
                ["identityEvidence", "主体依据"],
                ["fit", "设备适配"],
                ["size", "体量"],
                ["procurementRole", "采购角色"],
                ["opportunity", "机会与推断"],
                ["suggestion", "开发建议"],
              ].map(([k, l]) => field(k, l, detailDossier?.[k as keyof Dossier]))}
              {detailDisclosures.filter(item => item.field === "business" || item.field === "size").map(item => (
                <p key={item.field + item.value}>{item.value} · {disclosureLabel(item)}{" "}
                  <Link url={item.sourceUrl} label="披露原文" />
                </p>
              ))}
              {detailPurchase && (
                <section className="detail-field">
                  <h3>采购可能性</h3>
                  <p>
                    {({ open: "已核实开放询价", project: "项目级线索",
                      observation: "装机观察 / 暂无具体项目", excluded: "暂缓 / 排除" })[detailPurchase.category]}
                    {" · "}{detailPurchase.score === null ? "未评" : `${detailPurchase.score}/9`}
                  </p>
                  <p>{detailPurchase.explanation}</p>
                  {detailPurchase.focus?.nextQuestion && <p>下一步核实 · {detailPurchase.focus.nextQuestion}</p>}
                  {detailProjects.map((project, i) => (
                    <p key={i}>
                      {[project.eventDate || (project.sourceDate ? `发布 ${project.sourceDate} · 事件日期待核` : "事件日期待核"),
                        project.projectId, project.project, project.location, project.equipment,
                        project.verificationNote]
                        .filter(Boolean).join(" · ")}{" "}
                      <Link url={project.sourceUrl} label="项目原文" />
                    </p>
                  ))}
                  {detailPendingProjects.map((project, i) => (
                    <p key={i}>
                      {["项目待核", project.projectId, project.project, project.location,
                        project.verificationNote, project.nextQuestion].filter(Boolean).join(" · ")}{" "}
                      <Link url={project.sourceUrl} label="待核出处" />
                    </p>
                  ))}
                </section>
              )}
              <section className="detail-field">
                <h3>相关业务活跃</h3>
                {detailActivity ? (
                  <p>
                    活跃 · {detailActivity.eventDate} · {detailActivity.claim}{" "}
                    <Link url={detailActivity.sourceUrl} label="经营证据" />
                  </p>
                ) : (
                  <p>不活跃 · 本轮未核到近 24 个月的相关经营证据</p>
                )}
              </section>
              <h2>人员与公开工作直联</h2>
              {detailPeople.length ? (
                detailPeople.map((person) => (
                  <div key={person.name}>
                    <p>
                      {person.name} · {person.role || "职位待核实"}
                      {person.role && detailDisclosures.some(item => item.field === "role" &&
                        item.name === person.name && item.value === person.role && item.sourceUrl === person.sourceUrl) &&
                        "（职位由来源披露）"} ·{" "}
                      {person.channels.length ? "有公开个人渠道" : "个人直联未核实"}{" "}
                      <Link url={person.sourceUrl} label={detailDisclosures.some(item => item.field === "person" &&
                        item.value === person.name && item.sourceUrl === person.sourceUrl) ? "来源已披露" : "人员出处"} />
                    </p>
                    {person.channels.map((c, i) => (
                      <p key={i}>
                        {c.channel.includes("@") ? "个人工作邮箱" : c.channel.startsWith("http") ? "公开职业渠道" : "个人工作电话"} · {c.channel}{" "}
                        <Link url={c.sourceUrl} label="渠道出处" />
                        {c.status.startsWith("来源已披露") && <>
                          {" · "}{detailDisclosures.find(item => item.value === c.channel && item.name === c.name)?.purpose}
                          {" · "}{detailDisclosures.find(item => item.value === c.channel && item.name === c.name)?.date}
                          {" · "}{c.status}
                        </>}
                      </p>
                    ))}
                  </div>
                ))
              ) : (
                <p>尚未核实人员</p>
              )}
              <h2>公司地址与企业渠道</h2>
              {detailDossier?.addresses.map((a, i) => (
                <p key={i}>
                  {a.type} · {a.address} <Link url={a.sourceUrl} label="出处" />
                </p>
              ))}
              {detailContacts
                .filter((c) => c.kind !== "person" && !contactNeedsVerification(c))
                .map((c, i) => (
                  <p key={i}>
                    {c.name} / {c.role} · {c.channel}
                    <br />
                    <small>
                      {c.status}
                      {detailDisclosures.filter(item => item.field === "office" && item.value === c.channel && item.name === c.name)
                        .map(item => [item.scope === "brand" ? "品牌渠道・法人归属待确认" : "", item.purpose, item.date]
                          .filter(Boolean).map(value => " · " + value).join("")).join("")}
                      {contactPriority(c) === 3 ? " · 专项事务渠道" : ""}
                    </small>{" "}
                    <Link url={c.sourceUrl} label="来源" />
                  </p>
                ))}
              {detail.dossier.sourceReviews && (
                <details>
                  <summary>
                    二次网址核查（{detail.dossier.sourceReviews.length} 项）
                  </summary>
                  {detail.dossier.sourceReviews.map(
                    (item: NonNullable<Dossier["sourceReviews"]>[number]) => (
                      <p key={item.url}>
                        <Link url={item.url} label={item.url} /> ·{" "}
                        {item.outcome === "read"
                          ? "子代理报告已读"
                          : item.outcome === "blocked"
                            ? "子代理报告读取受限"
                            : "子代理未确认读到正文"}{" "}
                        ·{" "}
                        {item.checkedByExecutor
                          ? "执行器已下载正文"
                          : "执行器未取得正文"}
                        {item.detail && <small> · {item.detail}</small>}
                      </p>
                    ),
                  )}
                </details>
              )}
              {(detail.dossier.unverifiedWebsite ||
                detail.dossier.unverifiedPeople?.length > 0 ||
                detail.dossier.unverifiedAddresses?.length > 0 ||
                pendingContacts.length > 0) && (
                <section>
                  <h2>待核实线索</h2>
                  {detail.dossier.unverifiedWebsite && (
                    <p>
                      候选官网（归属待核实） ·{" "}
                      <Link
                        url={detail.dossier.unverifiedWebsite.url}
                        label={detail.dossier.unverifiedWebsite.url}
                      />{" "}
                      {detail.dossier.unverifiedWebsite.reason}{" "}
                      <Link
                        url={detail.dossier.unverifiedWebsite.sourceUrl}
                        label="线索来源"
                      />
                    </p>
                  )}
                  {detail.dossier.unverifiedPeople?.map((p: any, i: number) => (
                    <p key={i}>
                      人员及职位待核实 · {p.name} · {p.role}{" "}
                      <Link url={p.sourceUrl} label="线索来源" />
                    </p>
                  ))}
                  {detail.dossier.unverifiedAddresses?.map((a: Dossier["addresses"][number], i: number) => (
                    <p key={i}>
                      地址待核实 · {a.type} · {a.address}{" "}
                      <Link url={a.sourceUrl} label="线索来源" />
                    </p>
                  ))}
                  {pendingContacts.map((c: any, i: number) => (
                    <p key={i}>
                      {pendingContactLabel(c)} ·{" "}
                      {[c.name, c.role, c.channel].filter(Boolean).join(" · ")}{" "}
                      {c.status && <small> · {c.status} </small>}
                      <Link url={c.sourceUrl} label="线索来源" />
                    </p>
                  ))}
                </section>
              )}
              {detail.dossier.enterpriseRating && (
                <section className="detail-field">
                  <h3>企业初评 · {detail.dossier.enterpriseRating.grade} · 待人工复评</h3>
                  <p>{detail.dossier.enterpriseRating.reason}</p>
                  {detailDossier?.enterpriseRating?.sources.map((url, i) => <p key={url}>
                    <Link url={url} label={`初评出处 ${i + 1}`} />
                  </p>)}
                </section>
              )}
              <h2>{detail.dossier.projectRating ? "项目价值与履约置信" : "历史开发评级依据"}</h2>
              {detail.dossier.projectRating ? (
                <>
                  <p>项目评级 {detail.dossier.projectRating.grade} · 价值 V {detail.dossier.projectRating.value ?? "未评"} · 履约置信 C {detail.dossier.projectRating.confidence ?? "未评"}</p>
                  <ul>
                    <li>{detail.dossier.projectRating.valueReason}</li>
                    <li>{detail.dossier.projectRating.confidenceReason}</li>
                  </ul>
                </>
              ) : (
                <>
                  <p>{detail.dossier.score ?? "待评估"} / 9 · {customerGrade(detail.dossier)}</p>
                  <ul>
                    {detail.dossier.reasons.map((r: string, i: number) => <li key={i}>{r}</li>)}
                  </ul>
                </>
              )}
              <h2>事实、推断与来源</h2>
              {detail.dossier.facts.map((f: any, i: number) => (
                <div className="evidence" key={i}>
                  <span className="tag">
                    {f.kind === "fact" ? "原文支持" : "推断 / 待核实"}
                  </span>
                  <p>{f.claim}</p>
                  <blockquote>{f.quote}</blockquote>
                  <Link url={f.sourceUrl} label="原始来源" />
                  <small> {f.eventDate}</small>
                </div>
              ))}
              <h2>缺口与调查路径</h2>
              {detail.dossier.fieldAudit?.length > 0 && (
                <details>
                  <summary>两轮字段核查</summary>
                  {detail.dossier.fieldAudit.map((item: NonNullable<Dossier["fieldAudit"]>[number]) => (
                    <div className="evidence" key={item.field}>
                      <b>{item.field} · {item.status}</b>
                      {[item.first, item.second].map((round, i) => round && (
                        <p key={i}>
                          {i === 0 ? "首轮" : "二轮"} · {round.outcome} · {round.detail}
                          <br /><small>{round.attempts.join(" → ")}</small>
                        </p>
                      ))}
                    </div>
                  ))}
                </details>
              )}
              {detail.dossier.gaps.map((g: any, i: number) => (
                <div className="evidence" key={i}>
                  <b>
                    {g.category} · {g.status}
                  </b>
                  <p>{g.detail}</p>
                  <small>{g.attempts.join(" → ")}</small>
                </div>
              ))}
            </section>
          </div>
        )}
        <footer>
          资料来自公开来源，推断单独标示。开发价值分仅作参考。
          <span>{health?.database || "数据连接待检查"}</span>
        </footer>
      </main>
    </div>
  );
}
