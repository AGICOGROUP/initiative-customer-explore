"use client";
import { useEffect, useState, useRef } from "react";
import { customerGrade } from "../src/customer-grade";
import { disclosedDossier, disclosureLabel, profileDisclosureLabels } from "../src/disclosures";
import {
  contactNeedsVerification,
  contactPriority,
  displayedKeyContacts,
  displayedOtherWorkContacts,
  keyContactStatusLabel,
  pendingContactLabel,
  profileTags,
  displayedOperatingFact,
  qualifiedContactFindings,
} from "../src/dossier-presentation";
import type { Dossier } from "../src/domain";
import { contactFillFailure, workbenchEvent, workbenchNote, workbenchRunOutcome, workbenchStage } from "../src/workbench-presentation";
import { contactFillGapLabel, contactFillStatus, deepResearchActive, type FollowUpState } from "../src/customer-deep-presentation";
import { customerHasDirectContact, customerSummaries } from "../src/customer-summary";
import { researchProgress } from "../src/research-progress";
type Row = {
  id: string;
  dossier: any;
  relation: string;
  created_at: string;
  run_id: string;
  profile?: { product: string; type: string; workflow?: string };
  followUp?: FollowUpState;
};
type ContactFill = {
  enabled: boolean;
  eligible: number;
  metrics: { companies: number; sites: number; named: number; direct: number };
  batch: null | { id: string; total: number; queued: number; running: number; completed: number;
    updated: number; unchanged: number; failed: number; filled: number; incomplete: number; partial: number };
};
const statuses: Record<string, string> = {
  queued: "等待领取",
  running: "调查中",
  completed: "已完成",
  partial: "部分完成",
  failed: "执行失败",
  cancelled: "已取消",
};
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
  if (!r.ok) throw Object.assign(Error("请求未完成"), { status: r.status });
  return r.json();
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

function newFollowUpKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, value => value.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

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
    [openedDetail, setDetail] = useState<Row | null>(null),
    [stats, setStats] = useState<any>({}),
    [error, setError] = useState(""),
    [health, setHealth] = useState<any>(null),
    [requiresLogin, setRequiresLogin] = useState(false),
    [password, setPassword] = useState(""),
    [query, setQuery] = useState(""),
    [grade, setGrade] = useState(""),
    [busy, setBusy] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetNotice, setResetNotice] = useState("");
  const [deepRevision, setDeepRevision] = useState(0);
  const [deepPending, setDeepPending] = useState<Record<string, boolean>>({});
  const [deepStates, setDeepStates] = useState<Record<string, FollowUpState>>({});
  const [deepErrors, setDeepErrors] = useState<Record<string, string>>({});
  const deepInFlight = useRef(new Map<string, string>());
  const batchInFlight = useRef(new Set<string>());
  const batchObservations = useRef(new Map<string, string>());
  const batchKeys = useRef(new Map<string, string>());
  const [contactFillByRun, setContactFillByRun] = useState<Record<string, ContactFill>>({});
  const [batchPendingByRun, setBatchPendingByRun] = useState<Record<string, boolean>>({});
  const [batchErrors, setBatchErrors] = useState<Record<string, string>>({});
  const deepKeys = useRef(new Map<string, string>());
  const refreshGeneration = useRef(0);
  const lastSubmission = useRef<{ key: string; input: string } | null>(null);
  const currentTab = useRef(tab);
  const selectedResume = runs.find(run => run.id === selected)?.resume_count ?? 0;
  const [form, setForm] = useState({
    country: "",
    type: "",
    product: "混凝土搅拌站成套设备",
    notes: "",
    mode: "discover_contacts",
    contactList: "",
    sourceRun: "",
    target: "100",
    minutes: 120,
  });
  function openRun(id: string) {
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("run", id);
    else url.searchParams.delete("run");
    window.history.replaceState(null, "", url);
    currentTab.current = "tasks";
    if (id !== selected) {
      setQuery("");
      setGrade("");
    }
    setSelected(id);
    setTab("tasks");
    setDetail(null);
  }
  async function refresh() {
    const generation = refreshGeneration.current;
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
      if (generation !== refreshGeneration.current) return;
      setRuns(r);
      if (c) setCards(c);
      if (s) setStats(s);
    } catch (e) {
      if (generation !== refreshGeneration.current) return;
      if (e instanceof Error && "status" in e && e.status === 401) {
        setHealth(null);
        setRequiresLogin(true);
        return;
      }
      setError("暂时无法读取工作台，请刷新后重试。");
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
          const persisted = Object.fromEntries((data.cards as Row[])
            .filter(card => card.followUp?.job !== undefined)
            .map(card => [selected + ":" + card.id, card.followUp!]));
          if (Object.keys(persisted).length) setDeepStates(previous => ({...previous, ...persisted}));
          setResult(snapshot);
          loadSnapshot = false;
          setDetail(previous => previous?.run_id === selected
            ? data.cards.find((card: Row) => card.id === previous.id) ?? previous
            : previous);
          if (!["queued", "running"].includes(data.run.status)) {
            return;
          }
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
          lastError = "暂时无法读取任务，请稍后重试。";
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
  }, [selected, selectedResume, deepRevision]);
  useEffect(() => {
    if (!selected) return;
    const reload = () => setDeepRevision(value => value + 1);
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, [selected]);
  async function digCustomer(id: string) {
    const request = selected + ":" + id;
    if (!selected || deepInFlight.current.has(request) || batchInFlight.current.has(selected)) return false;
    const key = deepKeys.current.get(request) ?? newFollowUpKey();
    deepKeys.current.set(request, key);
    deepInFlight.current.set(request, key);
    setDeepPending(previous => ({...previous, [request]: true}));
    setDeepErrors(previous => ({...previous, [request]: ""}));
    try {
      const data: FollowUpState = await api(`customers/${id}/follow-up`, {runId: selected, requestId: key, purpose: "contacts"});
      setDeepStates(previous => ({...previous, [request]: data}));
      deepKeys.current.delete(request);
      return true;
    } catch (error) {
      if (error instanceof Error && "status" in error && typeof error.status === "number" && error.status < 500)
        deepKeys.current.delete(request);
      setDeepErrors(previous => ({...previous, [request]: contactFillFailure}));
      return false;
    } finally {
      deepInFlight.current.delete(request);
      setDeepPending(previous => ({...previous, [request]: false}));
      setDeepRevision(value => value + 1);
    }
  }
  const selectedResult = result?.run.id === selected ? result : null;
  const followUpCards: Row[] = selectedResult?.cards ?? [];
  const activeCompanyIds = followUpCards.filter(card => {
    const state = deepStates[selected + ":" + card.id] ?? card.followUp;
    return deepResearchActive(state?.job) || Boolean(state && state.job === undefined);
  }).map(card => card.id).sort().join(",");
  useEffect(() => {
    if (!selected || !activeCompanyIds) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const committedFields = new Map(activeCompanyIds.split(",").map(id => [
      id, (deepStates[selected + ":" + id] ??
        followUpCards.find(card => card.id === id)?.followUp)?.job?.changedFields?.join("|") ?? "",
    ]));
    async function poll() {
      const ids = activeCompanyIds.split(",");
      const statuses = await Promise.allSettled(ids.map(id =>
        api(`customers/${id}/follow-up?runId=${encodeURIComponent(selected)}`, undefined, controller.signal)));
      if (controller.signal.aborted) return;
      const updates: Record<string, FollowUpState> = {};
      let refreshSnapshot = false;
      statuses.forEach((status, index) => {
        if (status.status !== "fulfilled") return;
        const state: FollowUpState = status.value;
        updates[selected + ":" + ids[index]] = state;
        const fields = state.job?.changedFields.join("|") ?? "";
        if (!deepResearchActive(state.job) || committedFields.get(ids[index]) !== fields) refreshSnapshot = true;
        committedFields.set(ids[index], fields);
      });
      if (Object.keys(updates).length) setDeepStates(previous => ({...previous, ...updates}));
      if (refreshSnapshot) setDeepRevision(value => value + 1);
      if (statuses.some(status => status.status === "rejected" || deepResearchActive(status.value.job)))
        timer = setTimeout(poll, 3500);
    }
    timer = setTimeout(poll, 1800);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [selected, activeCompanyIds]);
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
  async function clearResearchRecords() {
    setResetting(true);
    setError("");
    setResetNotice("");
    try {
      const { token, tasks } = await api("workbench/reset", { action: "preview" });
      if (!window.confirm(`清空当前工作台的 ${tasks} 项任务，以及企业档案、候选、调查回执、事件、搜索历史和执行器任务缓存？系统会先保存备份（含历史 Excel）。正在运行或排队时无法清空。`)) return;
      const receipt = await api("workbench/reset", { action: "confirm", token });
      refreshGeneration.current++;
      setRuns([]);
      setCards([]);
      setStats({});
      setSelected("");
      setResult(null);
      setDetail(null);
      setQuery("");
      setGrade("");
      setForm(value => ({ ...value, sourceRun: "" }));
      lastSubmission.current = null;
      const url = new URL(window.location.href);
      url.searchParams.delete("run");
      window.history.replaceState(null, "", url);
      setResetNotice(`已清空挖掘记录。备份编号 ${receipt.backupId}`);
      await refresh();
    } catch (e) {
      setError("清空未完成，请确认没有运行中的任务后重试。");
      await refresh();
    } finally {
      setResetting(false);
    }
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const { contactList, sourceRun, ...fields } = form;
      const contactCompanies = contactList.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
        .map(line => {
          const [name, location, website] = line.split("|").map(value => value.trim());
          return { name, location, website };
        });
      const values = { ...fields, target: Number(form.target || "100"),
        ...(form.mode === "contacts" ? (sourceRun ? { sourceRunId: sourceRun } : { contactCompanies }) : {}) };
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
      setError("提交任务未完成，请核对输入后重试。");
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
  const taskCards = new Map<string, Row>(followUpCards.map(card => [card.id, card]));
  const allTaskCustomers = tab === "tasks" ? customerSummaries([...taskCards.values()]) : [];
  const taskCustomers = allTaskCustomers.filter(customer =>
    (!query || JSON.stringify(customer).toLowerCase().includes(query.toLowerCase())) &&
    (!grade || (customer.grade || "未评级") === grade));
  const canSupplement = hasFinished && health?.role === "operator";
  const contactFill = contactFillByRun[selected];
  const batchPending = batchPendingByRun[selected] ?? false;
  const batch = contactFill?.batch;
  const batchActive = Boolean(batch && batch.queued + batch.running > 0);
  const batchStatus = batchPending ? "提交中…" :
    batchActive && batch ? `进行中 · 已结束 ${batch.total - batch.queued - batch.running}/${batch.total} 家 · 三项齐全 ${batch.filled} 家` :
    batchErrors[selected] || (batch && (batch.total > 0 && batch.failed === batch.total ? contactFillFailure :
      `三项齐全 ${batch.filled} 家 · 部分补齐 ${batch.partial} 家 · 未补齐 ${Math.max(0, batch.incomplete - batch.partial)} 家 · 失败 ${batch.failed} 家`));
  async function supplementTaskContacts() {
    const runId = selected;
    if (!runId || batchInFlight.current.has(runId) || !contactFill?.enabled || !contactFill.eligible || batchActive) return;
    const requestId = batchKeys.current.get(runId) ?? newFollowUpKey();
    batchKeys.current.set(runId, requestId);
    batchInFlight.current.add(runId);
    setBatchPendingByRun(previous => ({...previous, [runId]: true}));
    setBatchErrors(previous => ({...previous, [runId]: ""}));
    try {
      const state: ContactFill = await api(`runs/${runId}/contact-fill`, {requestId});
      setContactFillByRun(previous => ({...previous, [runId]: state}));
      batchKeys.current.delete(runId);
      setDeepRevision(value => value + 1);
    } catch (error) {
      setBatchErrors(previous => ({...previous, [runId]: contactFillFailure}));
      if (error instanceof Error && "status" in error && typeof error.status === "number" && error.status < 500)
        batchKeys.current.delete(runId);
    } finally {
      batchInFlight.current.delete(runId);
      setBatchPendingByRun(previous => ({...previous, [runId]: false}));
    }
  }
  useEffect(() => {
    if (tab !== "tasks" || !selected || !selectedResult) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let batchWasActive = batchActive;
    async function refreshContactFill() {
      try {
        const state: ContactFill = await api(`runs/${selected}/contact-fill`, undefined, controller.signal);
        if (controller.signal.aborted || batchInFlight.current.has(selected)) return;
        setContactFillByRun(previous => ({...previous, [selected]: state}));
        const active = Boolean(state.batch && state.batch.queued + state.batch.running > 0);
        const progress = state.batch && [state.batch.id, state.batch.queued, state.batch.running,
          state.batch.completed, state.batch.updated, state.batch.failed, state.batch.incomplete,
          state.batch.filled, state.batch.partial].join(":");
        const previous = batchObservations.current.get(selected);
        if (progress) batchObservations.current.set(selected, progress);
        if ((batchWasActive && !active) || (progress && previous !== undefined && progress !== previous))
          setDeepRevision(value => value + 1);
        batchWasActive = active;
        if (active) timer = setTimeout(refreshContactFill, 3500);
      } catch {
        if (!controller.signal.aborted && batchWasActive) timer = setTimeout(refreshContactFill, 3500);
      }
    }
    void refreshContactFill();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [selected, selectedResult?.run.id, tab, deepRevision]);
  const serverMetrics = contactFill?.metrics;
  const taskCounts = serverMetrics ? {
    companies: serverMetrics.companies, plants: serverMetrics.sites, contacts: serverMetrics.named, direct: serverMetrics.direct,
  } : {
    companies: allTaskCustomers.length,
    plants: allTaskCustomers.reduce((count, row) => count + row.facilities.length, 0),
    contacts: allTaskCustomers.filter(row => row.contacts.length > 0).length,
    direct: allTaskCustomers.filter(customerHasDirectContact).length,
  };
  const detail = openedDetail && ((tab === "tasks" ? followUpCards : cards).find(card =>
    card.id === openedDetail.id && card.run_id === openedDetail.run_id) ?? openedDetail);
  const detailDossier = detail ? disclosedDossier(detail.dossier) : undefined;
  const libraryCustomers = tab === "library" ? customerSummaries(cards as Row[]) : [];
  const shownLibraryCustomers = libraryCustomers.filter(customer => shown.some((card: Row) => customer.cardIds.includes(card.id)));
  const detailCompany = detail && (tab === "tasks" ? allTaskCustomers : libraryCustomers)
    .find(customer => customer.cardIds.includes(detail.id));
  const detailCards = tab === "tasks" ? taskCards : new Map<string, Row>((cards as Row[]).map(card => [card.id,card]));
  const contactDossiers = detailCompany ? detailCompany.cardIds.flatMap(id => {
    const card = detailCards.get(id);
    return card ? [disclosedDossier(card.dossier)] : [];
  }) : detailDossier ? [detailDossier] : [];
  const contactDisclosures = contactDossiers.flatMap(dossier => dossier.disclosures ?? []);
  const detailPeople = detailCompany?.keyPeople ?? (detailDossier ? displayedKeyContacts(detailDossier) : []);
  const detailAddresses = detailCompany?.addressRecords ?? detailDossier?.addresses ?? [];
  const detailFacilities = detailCompany?.facilities ?? detailDossier?.discoveryResult?.facilities ?? [];
  const detailOtherContacts = detailDossier ? displayedOtherWorkContacts(detailDossier) : [];
  const detailDisclosures = detailDossier?.disclosures ?? [];
  const detailWebsite = detailCompany?.resultWebsite ?? detailDossier?.website ?? "";
  const detailWebsiteDossier = contactDossiers.find(dossier => dossier.website === detailWebsite);
  const detailWebsiteDisclosure = detailWebsiteDossier?.websiteEvidence ? undefined : contactDisclosures.find(item =>
    ["website", "brandWebsite"].includes(item.field) && item.value === detailWebsite);
  const detailWebsiteSource = detailWebsiteDossier?.websiteEvidence?.sourceUrl || detailWebsiteDisclosure?.sourceUrl;
  const detailPurchase: Dossier["purchaseAssessment"] = detail?.dossier.purchaseAssessment;
  const detailProjects: NonNullable<Dossier["projectSignals"]> = detail?.dossier.projectSignals ?? [];
  const detailPendingProjects: NonNullable<Dossier["unverifiedProjectSignals"]> =
    detail?.dossier.unverifiedProjectSignals ?? [];
  const detailActivity = detail && displayedOperatingFact(detail.dossier);
  const detailContacts: Dossier["contacts"] = detailDossier?.contacts ?? [];
  const certifiedOfficeMail = new Set(detailCompany?.contactFillOfficeEmails ?? []);
  const detailCompanyChannels = detailCompany ? [...detailCompany.companyChannels,
    ...detailContacts.filter(channel => contactPriority(channel) === 3)] : detailContacts;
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
            ["new", "发起调查"],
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
            {error}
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
                setError("登录失败，请核对访问密码后重试。");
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
                {health.canReset && (
                  <button type="button" className="secondary"
                    disabled={resetting || busy || runs.some(run => ["queued", "running"].includes(run.status))}
                    onClick={() => void clearResearchRecords()}>
                    {resetting ? "正在清空…" : "清空挖掘记录"}
                  </button>
                )}
                {resetNotice && <p role="status">{resetNotice}</p>}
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
                  <option value="discover_contacts">发现新客户并补全商务联系</option>
                  <option value="discover">仅发现企业名单</option>
                  <option value="refresh">补全 / 更新已有档案</option>
                  <option value="contacts">逐家补全商务联系</option>
                </select>
              </label>
              {form.mode !== "contacts" && <label>
                期望企业数
                <input
                  type="number"
                  min="1"
                  max="200"
                  value={form.target}
                  onChange={(e) => setForm({ ...form, target: e.target.value })}
                />
              </label>}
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
            {form.mode === "contacts" && <>
              <label>
                企业来源
                <select value={form.sourceRun} onChange={(e) => {
                  const prior = runs.find(run => run.id === e.target.value);
                  setForm({ ...form, sourceRun: e.target.value,
                    ...(prior ? { country: prior.input.country, type: prior.input.type, product: prior.input.product } : {}) });
                }}>
                  <option value="">手工输入企业名单</option>
                  {runs.filter(run => ["completed", "partial"].includes(run.status))
                    .map(run => <option key={run.id} value={run.id}>
                      {run.input.country} · {run.input.type || run.input.product} · {stamp(run.updated_at)}
                    </option>)}
                </select>
              </label>
              {!form.sourceRun && <label>
                企业名单（每行一家）
                <textarea rows={5} required value={form.contactList}
                  onChange={(e) => setForm({ ...form, contactList: e.target.value })}
                  placeholder="企业名称，遇到同名可写 企业名称 | 城市 | 官网" />
              </label>}
            </>}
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
              {busy ? "正在提交…" : form.mode === "contacts" ? "开始补全" : "开始挖掘"}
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
                          workbenchStage(result.run.stage || "")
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
                            ? `已保存 ${result.cards.length} 份原始档案`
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
                    {result.run.input.mode === "contacts" ? "指定补全" : "已发现"} {result.progress.discovered ?? "—"} 家{" · "}已建档{" "}
                    {result.progress.saved} 家{" · "}{result.progress.workflow === "customer-explore-pro"
                      ? `原文支持 ${result.progress.eligible} 家`
                      : result.progress.companyList
                      ? `原文支持 ${result.progress.eligible} 家`
                      : `首轮交卷 ${result.progress.firstSubmitted ?? "—"} 家 · 二轮完成 ${result.progress.secondCompleted ?? "—"} 家`}
                    {" · "}更新于{" "}
                    {stamp(result.run.updated_at)}
                  </p>
                )}
                {result.run.input.mode !== "contacts" && result.progress && result.cards.length > 0 && (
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
                    {" · "}暂无可展示关键联系人直联 {result.progress.evidence.noDirectContact} 家
                    （独立核实 {result.cards.length - result.progress.evidence.noVerifiedDirectContact} 家）
                  </p>
                )}
                {result.progress?.secondInterrupted?.map(
                  (item: { company: string; reason: string }) => (
                    <p className="note" key={item.company}>
                      二轮未完成 · {item.company} ·{" "}
                      {workbenchNote(item.reason, "调查未完成，已有资料已保留")}
                    </p>
                  ),
                )}
                <p>
                  {isInterrupted
                    ? "执行器已离线。已入库资料仍保留，等待执行器恢复。"
                    : workbenchRunOutcome(result.run.status, result.run.summary || "") ||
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
                        setError("任务操作未完成，请稍后重试。");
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
                          {stamp(e.created_at)}
                        </small>
                        <p>{workbenchEvent(e.kind)}</p>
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
                <small>{tab === "tasks" ? taskCustomers.length : shownLibraryCustomers.length}</small>
              </h2>
              <div className="customer-exports">
                {tab === "tasks" && selectedResult?.excelReady && (<><a
                    className="secondary excel-export"
                    href={`/api/runs/${selected}/excel`}
                  >
                    下载客户清单
                  </a><a href={`/api/runs/${selected}/excel?original=1`}>原始附件</a></>)}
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
            {tab === "tasks" && <div className="task-result-overview">
              <div className="task-result-metrics">
                <dl aria-label="本次任务汇总">
                  <div><dt>公司数</dt><dd>{taskCounts.companies}<small>家</small></dd></div>
                  <div><dt>厂址数</dt><dd>{taskCounts.plants}<small>处</small></dd></div>
                  <div><dt>有联系人</dt><dd>{taskCounts.contacts}<small>家</small></dd></div>
                  <div><dt>有关键联系人直联</dt><dd>{taskCounts.direct}<small>家</small></dd></div>
                </dl>
                <p>本次任务全部结果 · 当前显示 {taskCustomers.length} 家 · 厂址按记录地点去重 · 直联仅计本人公开电话或邮箱</p>
              </div>
              {canSupplement && <div className="task-profile-actions">
                <button type="button" disabled={batchPending || batchActive || !contactFill?.enabled || !contactFill.eligible}
                  title="仅查本次任务各公司缺失的关键联系人本人直联、官网或公司官方邮箱"
                  onClick={() => void supplementTaskContacts()}>批量补齐</button>
                {batchStatus && <span role="status">{batchStatus}</span>}
              </div>}
            </div>}
            <div className={tab === "tasks" ? "cards task-cards" : "cards"}>
              {tab === "tasks" ? taskCustomers.map(customer => {
                const id = customer.card.id;
                const plantSites = customer.facilities.map(site => site.site).join("、");
                const officialWebsite = customer.resultWebsite;
                const officialEmails = customer.contactFillOfficeEmails;
                const request = selected + ":" + id;
                const actions = customer.cardIds.map(memberId => ({
                  state: deepStates[selected + ":" + memberId] ?? taskCards.get(memberId)?.followUp,
                  pending: deepPending[selected + ":" + memberId],
                }));
                const states = actions.flatMap(action => action.state ? [action.state] : []);
                const followUp = states.find(state => deepResearchActive(state.job)) ??
                  states.find(state => state.job) ?? states[0];
                const qualification = followUp?.contactFill ?? actions[0].state?.contactFill;
                const deep = followUp?.job;
                const pending = actions.some(action => action.pending);
                const submitError = deepErrors[request];
                const canDig = canSupplement && contactFill?.enabled !== false && actions[0].state?.enabled !== false;
                const canSubmit = canDig && qualification?.eligible === true &&
                  !pending && !batchPending && !deepResearchActive(deep);
                const missing = contactFillGapLabel(qualification);
                const progress = followUp || qualification ? contactFillStatus({...followUp, contactFill: qualification}) : "";
                const status = pending ? "提交中…" : (deepResearchActive(deep) ? progress : submitError || progress) ||
                  (canDig && !qualification ? "补齐状态暂未加载" : "");
                return (
                  <div className="task-card-row" key={id}>
                    <article className="customer task-profile">
                      <header className="task-profile-header">
                        <h3>{customer.name}</h3>
                        <span className="task-profile-grade">{customer.grade || "未评级"}</span>
                        <span className="task-profile-region">{customer.region || "地区未核实"}</span>
                        <button className="text task-profile-detail" onClick={() => setDetail(customer.card)}
                          aria-label={`完整档案 · ${customer.name}`}>完整档案 →</button>
                      </header>
                      <div className="task-profile-facts">
                        <span><strong>{customer.websiteKind ? customer.websiteKind + "：" : !customer.contactFillWebsite && officialWebsite ? "网站线索（归属待核）：" : "官网："}</strong>{officialWebsite ?
                          <Link url={officialWebsite} label={new URL(officialWebsite).host} /> : "未核实"}</span>
                        <span><strong>{officialEmails.length || !customer.officeEmails.length ? "官方邮箱：" : "企业或部门邮箱："}</strong>
                          {customer.resultOfficeEmails.join("、") || "未核实"}</span>
                        <span className="task-profile-site" title={plantSites || undefined}><strong>厂址：</strong>{plantSites || "未核实"}</span>
                      </div>
                      {customer.contacts.length > 0 && <div className="task-profile-contacts">
                        {customer.contacts.map((person, index) => (
                          <div className="task-profile-person" key={person.name}>
                            <span><strong>关键联系人{index === 0 ? "A" : "B"}：</strong>{person.name}</span>
                            <span><strong>职位：</strong>{person.role || "未核实"}</span>
                            <span><strong>邮箱：</strong>{person.emails.join("、") || "未核实"}</span>
                            <span><strong>电话：</strong>{person.phones.join("、") || "未核实"}</span>
                          </div>
                        ))}
                      </div>}
                      {!customer.contacts.length && <p className="task-profile-no-person">关键联系人：未核实</p>}
                      {customer.contactLeads.map(item => <p className="task-profile-no-person" key={`lead-${item.name}-${item.value}-${item.purpose}-${item.date}`}>
                        <strong>联系人线索：</strong>{[item.name,item.value,item.purpose,item.date].filter(Boolean).join(" · ")}{" "}
                        <Link url={item.sourceUrl} label="来源" />
                      </p>)}
                      {customer.routingChannels.map(item => <p className="task-profile-no-person" key={`routing-${item.value}`}>
                        <strong>{item.purpose}：</strong>{item.value}{" "}<Link url={item.sourceUrl} label="来源" />
                        {item.reviewBasis === "indexed-cross-reference" && item.recordKey && <>{" "}<Link url={item.recordKey} label="交叉来源" /></>}
                      </p>)}
                    </article>
                    {(canDig || deep || pending || submitError) && <div className="task-profile-actions">
                      {canDig && <button type="button" className="secondary" aria-label={`补齐联系人 · ${customer.name}`}
                        disabled={!canSubmit} title={status !== contactFillFailure && missing ? "仅补缺项：" + missing : undefined}
                        onClick={() => { if (canSubmit) void digCustomer(id); }}>补齐联系人</button>}
                      {status && <span role="status">{status}</span>}
                    </div>}
                  </div>
                );
              }) : shownLibraryCustomers.map(customer => {
                const c = customer.card;
                const d = disclosedDossier(c.dossier);
                const gradeLabel = customerGrade(d);
                const hasEvidenceGap = d.depth !== "complete" || d.gaps.length > 0 ||
                  d.fieldAudit?.some((item) => !["已核实", "来源已披露"].includes(item.status));
                const activityFact = displayedOperatingFact(d);
                const contacts = customer?.contacts ?? [];
                const contactStatus = keyContactStatusLabel(d);
                const office = customer?.resultOfficeEmails ?? [];

                return (
                  <article className="customer" key={c.id}>
                    <div className="section-head">
                      <small>
                        {customer?.region || [d.country,d.city || "城市待核实"].join(" / ")}
                      </small>
                      <span className="score">
                        {(d.projectRating ? d.purchaseAssessment?.score : d.score) ?? "—"}
                        <small>/ 9</small>
                      </span>
                    </div>
                    <h2>{customer?.name || d.name}</h2>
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
                        {customer?.addresses.join("、") || "已查未找到 / 详见缺口"}
                      </dd>
                      {customer.sites.length > 0 && <>
                        <dt>厂址</dt>
                        <dd className="task-profile-site" title={customer.sites.join("、")}>{customer.sites.join("、")}</dd>
                      </>}
                      <dt>{customer.contactFillWebsite ? "官网" : "网站线索"}</dt>
                      <dd>
                        <Link url={customer?.resultWebsite || ""} />
                      </dd>
                      <dt>体量</dt>
                      <dd>{d.size || "待核实"}</dd>
                      <dt>活跃</dt>
                      <dd>
                        {activityFact
                          ? `活跃 · ${activityFact.claim}（${activityFact.eventDate}${activityFact.disclosed ? " · 来源已披露" : ""}）`
                          : "未核到近期经营证据"}
                      </dd>
                      <dt>{customer?.contactFillOfficeEmails.length ? "官方邮箱" : "企业渠道"}</dt>
                      <dd>{office.join("、") || customer?.officePhones.join("、") || "暂无已核实的业务联系渠道"}</dd>
                      <dt>关键联系人</dt>
                      <dd>{contacts.length ? contacts.map((person,index) => (
                        <div key={person.name}>{["AB"[index], person.name, person.role, ...person.emails, ...person.phones]
                          .filter(Boolean).join(" · ")}</div>
                      )) : "暂未核实"}{contactStatus && ` · ${contactStatus}`}</dd>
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
            {!(tab === "tasks" ? taskCustomers.length : shownLibraryCustomers.length) && (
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
              <h1>{detailCompany?.name || detail.dossier.name}</h1>
              {detail.dossier.researchStatus && <p className="note">{workbenchNote(detail.dossier.researchStatus, "调查未完成")}</p>}
              <p>
                {detailWebsite && !detailCompany?.contactFillWebsite ? "网站线索（归属待核）" : "官网"} <Link url={detailWebsite} />
                {detailWebsiteDisclosure && <> · {disclosureLabel(detailWebsiteDisclosure)}</>}
                {detailWebsite && detailWebsiteSource && (
                    <>
                      {" "}
                      ·{" "}
                      <Link
                        url={detailWebsiteSource}
                        label={detailWebsiteDisclosure || !detailCompany?.contactFillWebsite ? "披露原文" : "官网归属依据"}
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
              {field("business", "企业画像", detailCompany?.explicitProfile || detailDossier?.business || detailCompany?.profile)}
              {[
                ["identityEvidence", "主体依据"],
                ["fit", "设备适配"],
                ["size", "体量"],
                ["procurementRole", "采购角色"],
                ["opportunity", "机会与推断"],
                ["suggestion", "开发建议"],
              ].map(([k, l]) => field(k, l, detailDossier?.[k as keyof Dossier]))}
              {detailDisclosures.filter(item => item.field in profileDisclosureLabels).map(item => (
                <p key={JSON.stringify([item.field, item.value, item.date, item.purpose, item.sourceUrl])}>
                  {profileDisclosureLabels[item.field as keyof typeof profileDisclosureLabels]} · {disclosureLabel(item)}
                  {" · 原文："}{item.value}{" "}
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
                        workbenchNote(project.verificationNote)]
                        .filter(Boolean).join(" · ")}{" "}
                      <Link url={project.sourceUrl} label="项目原文" />
                    </p>
                  ))}
                  {detailPendingProjects.map((project, i) => (
                    <p key={i}>
                      {["项目待核", project.projectId, project.project, project.location,
                        workbenchNote(project.verificationNote), project.nextQuestion].filter(Boolean).join(" · ")}{" "}
                      <Link url={project.sourceUrl} label="待核出处" />
                    </p>
                  ))}
                </section>
              )}
              {detailDisclosures.some(item => item.field === "project") && (
                <section className="detail-field">
                  <h3>公开披露的项目进展</h3>
                  {detailDisclosures.filter(item => item.field === "project").map(item => (
                    <p key={item.sourceUrl + item.value}>
                      {[item.purpose, item.value, item.eventDate && "事件日期 " + item.eventDate, item.date && "来源日期 " + item.date, "买方与采购窗口待核"].filter((value, index, list) => value && list.indexOf(value) === index).join(" · ")}{" "}
                      <Link url={item.sourceUrl} label="披露原文" />
                    </p>
                  ))}
                </section>
              )}
              <section className="detail-field">
                <h3>相关业务活跃</h3>
                {detailActivity ? (
                  <p>
                    活跃 · {detailActivity.eventDate} · {detailActivity.claim}{" "}
                    <Link url={detailActivity.sourceUrl} label={detailActivity.disclosed ? "来源已披露" : "经营证据"} />
                  </p>
                ) : (
                  <p>不活跃 · 本轮未核到近 24 个月的相关经营证据</p>
                )}
              </section>
              {detailDisclosures.filter(item => item.field === "activity" && item.purpose !== detailActivity?.claim).map(item => (
                <p key={item.sourceUrl + item.value}>{[item.date, item.purpose, item.value].filter((value, index, list) => value && list.indexOf(value) === index).join(" · ")}{" "}
                  <Link url={item.sourceUrl} label="来源已披露" />
                </p>
              ))}
              {detailDossier && qualifiedContactFindings(detailDossier).length > 0 && (
                <section className="detail-field">
                  <h3>公开渠道核查</h3>
                  {qualifiedContactFindings(detailDossier).map(item => (
                    <p key={item.field}>{item.field} · 本轮已查未找到 · {workbenchNote(item.detail)}</p>
                  ))}
                </section>
              )}
              <h2>关键联系人与公开工作直联</h2>
              {detailDossier && (!detailCompany || detailCompany.cardIds.length === 1 || !detailPeople.length) &&
                keyContactStatusLabel(detailDossier) && <p>{keyContactStatusLabel(detailDossier)}</p>}
              {detailPeople.length ? (
                detailPeople.map((person) => (
                  <div key={person.name}>
                    <p>
                      {person.name} · {person.role || "职位待核实"}
                      {person.role && contactDisclosures.some(item => item.field === "role" &&
                        item.name === person.name && item.value === person.role && item.sourceUrl === person.sourceUrl) &&
                        "（职位由来源披露）"} ·{" "}
                      {person.channels.length ? "有公开个人渠道" : "个人直联未核实"}{" "}
                      <Link url={person.sourceUrl} label={contactDisclosures.some(item => item.field === "person" &&
                        item.value === person.name && item.sourceUrl === person.sourceUrl) ? "来源已披露" : "人员出处"} />
                    </p>
                    {person.channels.map((c, i) => (
                      <p key={i}>
                        {c.channel.includes("@") ? "个人工作邮箱" : c.channel.startsWith("http") ? "公开职业渠道" : "个人工作电话"} · {c.channel}{" "}
                        <Link url={c.sourceUrl} label="渠道出处" />
                        {c.status.startsWith("来源已披露") && <>
                          {" · "}{contactDisclosures.find(item => item.value === c.channel && item.name === c.name)?.purpose}
                          {" · "}{contactDisclosures.find(item => item.value === c.channel && item.name === c.name)?.date}
                          {" · "}{c.status}
                        </>}
                      </p>
                    ))}
                  </div>
                ))
              ) : (
                <p>尚未核实关键联系人</p>
              )}
              {detailOtherContacts.length > 0 && <>
                <h2>其他具名工作联系</h2>
                {detailOtherContacts.map(c => <p key={c.name + c.channel}>
                  {[c.name, c.role, c.channel].filter(Boolean).join(" · ")} <Link url={c.sourceUrl} label="来源" />
                </p>)}
              </>}
              <h2>公司地址与企业渠道</h2>
              {detailAddresses.map((a, i) => (
                <p key={i}>
                  {a.type} · {a.address} <Link url={a.sourceUrl} label="出处" />
                </p>
              ))}
              {detailCompanyChannels
                .filter((c) => c.kind !== "person" && !contactNeedsVerification(c))
                .map((c, i) => (
                  <p key={i}>
                    {certifiedOfficeMail.has(c.channel.trim()) ? "公司官方邮箱" : c.channel.includes("@") ? "企业或部门邮箱" : "企业或部门转接"} · {c.name} / {c.role} · {c.channel}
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
                        {item.detail && <small> · {workbenchNote(item.detail)}</small>}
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
                      {workbenchNote(detail.dossier.unverifiedWebsite.reason, "网站归属待确认")}{" "}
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
              {detailFacilities.length > 0 && (
                <section className="detail-field">
                  <h3>厂站及生产状态</h3>
                  <ul>
                    {detailFacilities.map((facility: {
                      id: string; site: string; status: "operating" | "closed" | "project" | "non_production" | "pending";
                      process: string; capacity: string; date: string; sourceUrl: string;
                    }) => (
                      <li key={facility.id}>
                        {[facility.site, { operating: "实际在营", closed: "停产", project: "项目阶段",
                          non_production: "非生产", pending: "待核" }[facility.status], facility.process,
                          facility.capacity, facility.date].filter(Boolean).join(" · ")}{" "}
                        <Link url={facility.sourceUrl} label={facility.site + " · 生产状态出处"} />
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {detail.dossier.discoveryResult && (
                <section className="detail-field">
                  <h3>{detail.profile?.workflow === "customer-explore-pro" ? "厂址与法人证据" :
                    detail.dossier.fieldAudit?.length ? "发现阶段出处" :
                    detail.dossier.discoveryResult.status === "source-supported" ? "公开原文支持 · 未逐家复核" : "待核线索"}</h3>
                  {detail.dossier.discoveryResult.evidence.map((source: {sourceUrl: string; basis: string; quote: string}, i: number) => (
                    <p key={i}>{source.quote} · <Link url={source.sourceUrl} label={source.basis === "original" ? "发现原文" : "待核线索出处"} /></p>
                  ))}
                </section>
              )}
              <h2>本轮完整来源事实</h2>
              <p>收录执行器核实的事实及有公开原文、归属清楚的来源披露。后者的证据级别与核实状态单独标注。</p>
              {detailDisclosures.filter(item => ["registration", "ownership", "finance", "business", "size", "activity",
                "project", "profileFact", "relatedOffice", "office", "address", "website", "brandWebsite"].includes(item.field)).map(item => (
                <div className="evidence" key={JSON.stringify([item.field, item.value, item.date, item.eventDate, item.sourceUrl, item.quote])}>
                  <span className="tag">{disclosureLabel(item)}</span>
                  <p>{[item.date, item.name, item.purpose, item.value].filter(Boolean).join(" · ")}</p>
                  <blockquote>{item.quote}</blockquote>
                  {item.entityQuote && <blockquote>{item.entityQuote}</blockquote>}
                  {item.contextQuote && <blockquote>{item.contextQuote}</blockquote>}
                  <Link url={item.sourceUrl} label="披露原文" />
                </div>
              ))}
              {detailDossier?.sourceFacts?.map(fact => (
                <div className="evidence" key={JSON.stringify([fact.sourceUrl, fact.claim, fact.quote, fact.eventDate])}>
                  <span className="tag">来源披露／未独立复核 · {fact.subject} · {fact.category}</span>
                  <p>{fact.eventDate && fact.eventDate + " · "}{fact.claim}</p>
                  <blockquote>{fact.quote}</blockquote>
                  {fact.entityQuote && <blockquote>{fact.entityQuote}</blockquote>}
                  {fact.contextQuote && <blockquote>{fact.contextQuote}</blockquote>}
                  <Link url={fact.sourceUrl} label="原文出处" />
                </div>
              ))}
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
                          {i === 0 ? "首轮" : "二轮"} · {round.outcome} · {workbenchNote(round.detail)}
                          <br /><small>{round.attempts.map(attempt => workbenchNote(attempt)).join(" → ")}</small>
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
                  <p>{workbenchNote(g.detail)}</p>
                  <small>{g.attempts.map((attempt: string) => workbenchNote(attempt)).join(" → ")}</small>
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
