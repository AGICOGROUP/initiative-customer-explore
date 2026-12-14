type State = "done" | "running" | "pending" | "failed" | "skipped";
type Input = {
  job: {
    phase: string;
    status: string;
    note: string;
    progress: { outcome?: string; errors?: number };
  };
  reports?: { source: string; ok: boolean }[];
  cards: unknown[];
  contactBatch?: { status: string };
  nativeState?: { workflow?: { id: string; status: string }[] };
};
export function phaseStrip({
  job,
  reports = [],
  cards,
  contactBatch: batch,
  nativeState,
}: Input) {
  const frozen =
    job.phase === "enrich" ||
    job.progress.outcome === "discovery_only" ||
    !!cards.length;
  const queued = job.status === "queued";
  const running = job.status === "running";
  const review = reports.find((r) => r.source.startsWith("独立企业与运营变更"));
  const gap = /交叉核对|完成覆盖复查/.test(job.note);
  const counts = /发现渠道\s*(\d+)\/(\d+)/.exec(job.note);
  const merging =
    job.note.includes("完成覆盖复查") || (!!counts && counts[1] === counts[2]);
  const stage = frozen
    ? 5
    : merging
      ? 4
      : gap
        ? 3
        : /读取行业底表|发现渠道/.test(job.note)
          ? 2
          : 1;
  const channels =
    "名录原件 · 企业库 · 百科分类 · 地图场所 · 厂级年报 · 认证许可 · 法人追查 · 行业底表 · 分区补漏";
  const roles = "领英核查 · 官网与行业找人 · 任职核验 · 直联与转接";
  const steps = [
    ["trigger", "任务启动", "接收调查条件"],
    ["locate", "来源定位", "定位当地名录、登记与许可来源"],
    ["search", "多渠道并行搜索", channels],
    ["review", "运营变更复查", "按名单缺口补查独立企业和运营变更"],
    ["merge", "去重与判定", "合并运营主体与厂址，确定入选名单"],
    ["write", "名单冻结", "保存公司名单和厂址"],
    ["people", "联系人调查", roles],
    ["delivery", "交付", "逐家写入并汇总结果"],
  ];
  const manual = !!batch && ["running", "queued"].includes(batch.status);
  const nodes = steps.map(([id, title, detail], i) => {
    let status: State = "pending";
    if (frozen) {
      status = "done";
      if (
        i === 1 &&
        reports.some((r) => r.source === "寻找本地权威来源" && !r.ok)
      )
        status = "failed";
      if (
        i === 2 &&
        reports.some(
          (r) => r !== review && r.source !== "寻找本地权威来源" && !r.ok,
        )
      )
        status = "failed";
      if (i === 3) status = !review ? "skipped" : review.ok ? "done" : "failed";
      if (i === 6) {
        if (batch)
          status =
            batch.status === "running"
              ? "running"
              : batch.status === "queued"
                ? "pending"
                : batch.status === "done"
                  ? "done"
                  : batch.status === "cancelled"
                    ? "skipped"
                    : "failed";
        else if (!cards.length || job.progress.outcome === "discovery_only")
          status = "skipped";
        else if (running || queued) status = running ? "running" : "pending";
        else if (
          job.progress.errors ||
          nativeState?.workflow?.some(
            (n) =>
              n.status === "failed" &&
              ["linkedin", "contacts", "enrich"].includes(n.id),
          ) ||
          ["cancelled", "failed"].includes(job.status) ||
          ["timed_out", "research_paused"].includes(job.progress.outcome || "")
        )
          status = "failed";
      }
      if (i === 7) {
        if (manual || running || queued) status = "pending";
        else if (job.status !== "done" || (batch && batch.status !== "done"))
          title = "保留已有结果";
      }
    } else if (!queued) {
      if (i < stage) status = "done";
      if (i === stage)
        status = running
          ? "running"
          : job.status === "cancelled"
            ? "skipped"
            : "failed";
      if (i === 3 && merging && !gap) status = "skipped";
    }
    return { id, title, detail, status };
  });
  const current = nodes.find((n) => n.status === "running");
  return {
    nodes,
    caption:
      current?.id === "search" || current?.id === "people"
        ? current.detail
        : "",
  };
}
