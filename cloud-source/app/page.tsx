"use client";
import { useEffect, useState, useRef } from "react";
type Row = {
  id: string;
  dossier: any;
  relation: string;
  created_at: string;
  run_id: string;
  profile?: { product: string; type: string };
};
const statuses: Record<string, string> = {
  queued: "排队中",
  running: "调查中",
  completed: "已完成",
  partial: "部分完成",
  failed: "执行失败",
  cancelled: "已取消",
};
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
  const d: any = await r.json();
  if (!r.ok) throw Error(d.error);
  return d;
}
const stamp = (date: string) => new Date(date).toLocaleString("zh-CN");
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
    [password, setPassword] = useState(""),
    [query, setQuery] = useState(""),
    [grade, setGrade] = useState(""),
    [busy, setBusy] = useState(false);
  const requestKey = useRef("");
  const [form, setForm] = useState({
    country: "",
    type: "商混生产企业",
    product: "混凝土搅拌站成套设备",
    notes: "",
    mode: "discover",
    target: 3,
    minutes: 15,
  });
  async function refresh() {
    try {
      const h = await api("health");
      setHealth(h);
      const [r, c, s] = await Promise.all([
        api("runs"),
        api("customers"),
        api("stats"),
      ]);
      setRuns(r);
      setCards(c);
      setStats(s);
      if (selected) setResult(await api("runs/" + selected));
    } catch (e) {
      setError(String(e));
    }
  }
  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 5000);
    return () => clearInterval(timer);
  }, [selected]);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      requestKey.current ||= crypto.randomUUID();
      const r = await api("runs", { key: requestKey.current, input: form });
      requestKey.current = "";
      setSelected(r.id);
      setTab("tasks");
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const shown = (
    selected && tab === "tasks" ? result?.cards || [] : cards
  ).filter(
    (c: Row) =>
      (!query ||
        JSON.stringify(c.dossier)
          .toLowerCase()
          .includes(query.toLowerCase())) &&
      (!grade || c.dossier.grade === grade),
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
          <small>云端客户研究工作台</small>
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
          <small>CLOUD EDITION / 0.2</small>
        </div>
      </aside>
      <main>
        <header>
          <div>
            <small>AGICO INTELLIGENCE</small>
            <h1>
              {
                {
                  overview: "从线索，到值得开发的客户",
                  new: "定义本次研究方向",
                  tasks: "每一次调查，都有记录",
                  library: "持续积累的企业档案",
                }[tab]
              }
            </h1>
          </div>
          <span className="status">● {health ? "工作台在线" : "连接中"}</span>
        </header>
        {error && (
          <div role="alert" className="error">
            {error}
            <button onClick={() => setError("")}>关闭</button>
          </div>
        )}
        {!health && (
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
                    onClick={() => {
                      setSelected(r.id);
                      setTab("tasks");
                    }}
                  >
                    <div>
                      <b>
                        {r.input.country} · {r.input.type}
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
              <span className="muted">一次提交，云端排队与调查</span>
            </div>
            <div className="grid-two">
              {[
                [
                  "country",
                  "目标国家 / 地区",
                  "例如：印度西部，按经营地点筛选",
                ],
                ["type", "目标客户类型", "商混企业、预制构件企业、EPC…"],
                ["product", "设备 / 使用场景", "已确认的产品用途"],
              ].map(([key, label, placeholder]) => (
                <label key={key}>
                  {label}
                  <input
                    required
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
                  max="30"
                  value={form.target}
                  onChange={(e) =>
                    setForm({ ...form, target: Number(e.target.value) })
                  }
                />
              </label>
              <label>
                本轮时间上限（分钟）
                <input
                  type="number"
                  min="2"
                  max="60"
                  value={form.minutes}
                  onChange={(e) =>
                    setForm({ ...form, minutes: Number(e.target.value) })
                  }
                />
              </label>
            </div>
            <label>
              补充条件、排除项或指定企业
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
            <button disabled={busy || health.role === "viewer"}>
              {busy ? "正在创建…" : "创建研究任务 →"}
            </button>
          </form>
        )}
        {health && tab === "tasks" && (
          <>
            <div className="task-picker">
              <select
                aria-label="选择任务"
                value={selected}
                onChange={(e) => setSelected(e.target.value)}
              >
                <option value="">选择任务查看交付</option>
                {runs.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.input.country} / {r.input.type} · {statuses[r.status]}
                  </option>
                ))}
              </select>
            </div>
            {result && selected && (
              <section className="panel">
                <div className="section-head">
                  <div>
                    <small>{result.run.id}</small>
                    <h2>
                      {result.run.input.country} · {result.run.stage}
                    </h2>
                  </div>
                  <span className="tag">{statuses[result.run.status]}</span>
                </div>
                <p>
                  {result.run.summary ||
                    "任务保存在云端，等待 ChatGPT 云端执行端领取或继续调查；关闭网页不删除任务。"}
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
                            { key: crypto.randomUUID() },
                          );
                          setSelected(r.id);
                        }
                        await refresh();
                      } catch (e) {
                        setError(String(e));
                      }
                    }}
                  >
                    {["queued", "running"].includes(result.run.status)
                      ? "取消任务"
                      : "继续调查（新建关联任务）"}
                  </button>
                  <a href={"/api/export?run=" + selected}>导出本次 CSV ↗</a>
                </div>
                <details>
                  <summary>实际执行记录（{result.events.length}）</summary>
                  <div className="events">
                    {result.events.map((e: any) => (
                      <div key={e.id}>
                        <small>
                          {stamp(e.created_at)} / {e.kind}
                        </small>
                        <p>{e.message}</p>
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
              <h2>
                {tab === "tasks" ? "本次客户卡片" : "企业档案"}{" "}
                <small>{shown.length}</small>
              </h2>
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
                {["优先开发", "常规开发", "观察", "待评估"].map((g) => (
                  <option key={g}>{g}</option>
                ))}
              </select>
            </div>
            <div className="cards">
              {shown.map((c: Row) => {
                const d = c.dossier;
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
                      <span className="tag">{d.grade}</span>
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
                暂无已保存的客户卡片。研究结果会在调查及证据核对后逐家出现。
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
                {detail.dossier.score ?? "待评估"} / 9 · {detail.dossier.grade}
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
