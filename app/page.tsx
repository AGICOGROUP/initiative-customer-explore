"use client";
import { useEffect, useState, useRef } from "react";
import { customerGrade } from "../src/customer-grade";
import type { Dossier } from "../src/domain";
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
async function api(url: string, body?: unknown) {
  const r = await fetch(
    "/api/" + url,
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : undefined,
  );
  const d = await r.json();
  if (!r.ok) throw Object.assign(Error(d.error), { status: r.status });
  return d;
}
const stamp = (date: string) => new Date(date).toLocaleString("zh-CN");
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
    <span>未找到已核实官网</span>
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
    setSelected(id);
    setTab("tasks");
    setDetail(null);
  }
  async function refresh() {
    try {
      const h = await api("health");
      setHealth(h);
      setRequiresLogin(false);
      const [r, c, s] = await Promise.all([
        api("runs"),
        api("customers"),
        api("stats"),
      ]);
      setRuns(r);
      setCards(c);
      setStats(s);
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
    setResult(null);
    if (!selected) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refreshRun() {
      try {
        const data = await api("runs/" + selected);
        if (active) setResult(data);
      } catch (e) {
        if (active) setError(String(e));
      } finally {
        if (active) timer = setTimeout(refreshRun, 3000);
      }
    }
    void refreshRun();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [selected]);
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
  const hasStarted =
    selectedResult?.run.status === "running" &&
    selectedResult.run.stage !== "已领取";
  const savedEvents: { payload?: { companyId?: string; depth?: string } }[] =
    selectedResult?.events.filter(
      (event: { kind: string }) => event.kind === "customer",
    ) || [];
  const savedCount = new Set(
    savedEvents.map((event) => event.payload?.companyId).filter(Boolean),
  ).size;
  const researched = selectedResult?.cards.length
    ? selectedResult.cards.filter(
        (card: Row) => card.dossier.depth === "complete",
      ).length
    : new Set(
        savedEvents
          .filter((event) => event.payload?.depth === "complete")
          .map((event) => event.payload?.companyId)
          .filter(Boolean),
      ).size;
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
      (!grade ||
        (health?.remote ? customerGrade(c.dossier) : c.dossier.grade) ===
          grade),
  );
  const field = (key: string, label: string, value: unknown) => (
    <section className="detail-field" key={key}>
      <h3>{label}</h3>
      <p>{String(value || "尚未查明")}</p>
    </section>
  );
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
                    <strong>
                      {hasFinished
                        ? "任务已完成"
                        : isInterrupted
                          ? "执行中断"
                          : "执行中"}
                      {!hasFinished && !isInterrupted && (
                        <span className="task-state-dots" aria-hidden="true">
                          ...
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
                <p className="note">
                  {result.run.input.type || "按产品分析客群"} ·{" "}
                  {result.run.input.product} · 目标 {result.run.input.target} 家
                  {result.run.input.notes && <> · {result.run.input.notes}</>}
                </p>
                {health.remote && (
                  <p className="note" aria-live="polite">
                    已发现并留存{" "}
                    {result.events.findLast((e: any) => e.kind === "discovery")
                      ?.payload?.count ?? "—"}{" "}
                    家{" · "}已建档 {result.cards.length || savedCount} 家
                    {" · "}深查完成 {researched} 家{" · "}更新于{" "}
                    {stamp(result.run.updated_at)}
                  </p>
                )}
                <p>
                  {isInterrupted
                    ? "执行器已离线。已入库资料仍保留，等待执行器恢复。"
                    : displayExecutionText(result.run.summary || "") ||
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
                <option value="">全部客户等级</option>
                {(health.remote
                  ? ["AA", "A", "B", "C", "C1"]
                  : ["优先开发", "常规开发", "观察", "待评估"]
                ).map((g) => (
                  <option key={g}>{g}</option>
                ))}
              </select>
            </div>
            <div className={tab === "tasks" ? "cards task-cards" : "cards"}>
              {shown.map((c: Row) => {
                const d = c.dossier;
                if (tab === "tasks") {
                  const gradeLabel = customerGrade(d);
                  const region = `${d.country} / ${d.city || "城市待核实"}`;
                  const summary = (
                    d.business ||
                    d.fit ||
                    "业务情况待核实"
                  ).replace(/\[([^\]]+)\]\(https?:\/\/[^)\s]+\)/g, "$1");
                  const contacts: Dossier["contacts"] = d.contacts;
                  const people = contacts.filter(
                    (contact) =>
                      contact.kind === "person" && contact.name.trim(),
                  );
                  const keyContact =
                    people.find((contact) =>
                      /采购|设备|厂长|厂站|运营|procurement|equipment|plant|operations/i.test(
                        contact.role,
                      ),
                    ) ?? people[0];
                  const contactText = keyContact
                    ? [keyContact.name, keyContact.role]
                        .filter(Boolean)
                        .join(" · ")
                    : "暂未核实";
                  const profileTags = [
                    ...new Set<string>(
                      d.tags.map((tag: string) => tag.trim()).filter(Boolean),
                    ),
                  ].slice(0, 5);
                  return (
                    <article className="customer task-customer" key={c.id}>
                      <span
                        className="task-customer-grade"
                        data-grade={gradeLabel}
                        title={`客户等级 ${gradeLabel}`}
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
                            {d.depth === "complete" ? "深查完成" : "调查有缺口"}
                          </span>
                        </div>
                        <span className="score">
                          {d.score ?? "—"}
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
                          {profileTags.length > 0 && (
                            <div className="tags task-customer-profile-tags">
                              {profileTags.map((tag) => (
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
                            </span>
                            <span>
                              <b>联系</b>{" "}
                              {contacts.some((contact) => contact.channel)
                                ? "有公开联系渠道"
                                : "暂无已核实联系渠道"}
                            </span>
                            <span>
                              <b>关键联系人</b> {contactText}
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
                        {d.score ?? "—"}
                        <small>/ 9</small>
                      </span>
                    </div>
                    <h2>{d.name}</h2>
                    <div className="tags">
                      <span className="tag">
                        {health.remote ? customerGrade(d) : d.grade}
                      </span>
                      <span className="tag">
                        {d.match === "matched" ? "业务匹配" : "待核实"}
                      </span>
                      <span className="tag">
                        {d.depth === "complete" ? "深查完成" : "调查有缺口"}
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
                      <dd>{d.activity || "待核实"}</dd>
                      <dt>联系</dt>
                      <dd>
                        {d.contacts[0]
                          ? `${d.contacts[0].name} ${d.contacts[0].role} · ${d.contacts[0].channel}`
                          : "暂无已核实联系渠道"}
                      </dd>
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
              {tab === "tasks" && (
                <p>
                  官网 <Link url={detail.dossier.website} />
                  <br />
                  <small>
                    {detail.relation} · {stamp(detail.created_at)} ·{" "}
                    {detail.profile?.product || "查看来源任务"} ·{" "}
                    {detail.profile?.type}
                  </small>
                </p>
              )}
              <div className="tags">
                {detail.dossier.tags.map((t: string) => (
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
                ["activity", "相关业务活跃"],
                ["procurementRole", "采购角色"],
                ["opportunity", "机会与推断"],
                ["suggestion", "开发建议"],
              ].map(([k, l]) => field(k, l, detail.dossier[k]))}
              <h2>地址与联系渠道</h2>
              {detail.dossier.addresses.map((a: any, i: number) => (
                <p key={i}>
                  {a.type} · {a.address} <Link url={a.sourceUrl} label="出处" />
                </p>
              ))}
              {detail.dossier.contacts.map((c: any, i: number) => (
                <p key={i}>
                  {c.name} / {c.role} · {c.channel}
                  <br />
                  <small>{c.status}</small>{" "}
                  <Link url={c.sourceUrl} label="来源" />
                </p>
              ))}
              <h2>评价依据</h2>
              <p>
                {detail.dossier.score ?? "待评估"} / 9 ·{" "}
                {health?.remote
                  ? customerGrade(detail.dossier)
                  : detail.dossier.grade}
              </p>
              <ul>
                {detail.dossier.reasons.map((r: string, i: number) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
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
