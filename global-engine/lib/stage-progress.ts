type Activity = { time: number; kind: string; detail: string };
type StageInput = {
  phase: string;
  note: string;
  running: boolean;
  observedAt: number;
  updated: number;
  done: number;
  total: number;
  activity?: Activity[];
};

export function stageProgress(input: StageInput) {
  const { phase, note, running, observedAt, updated, activity = [] } = input;
  if (!running || !["discovering", "enriching", "filling"].includes(phase)) return null;
  let { done, total } = input;
  let label = phase === "filling" ? "补齐联系人" : phase === "enriching" ? "逐家背调" : "企业发现";
  let unit = "家";
  if (phase === "discovering") {
    done = 0;
    total = 0;
    const latest = activity.find(row => row.kind === "进度");
    if (latest) {
      try {
        const event = JSON.parse(latest.detail);
        if (event.message === note) {
          done = event.done;
          total = event.total;
        }
      } catch { /* Older logs may be plain text. */ }
    }
    if (/^(读取行业底表|发现渠道)/.test(note)) { label = "企业发现"; unit = "个渠道"; }
    else if (/^多轮搜索复查第 \d+ 轮/u.test(note)) {
      label = "多轮搜索复查";
      unit = "轮";
    } else if (note.startsWith("新闻")) {
      label = "新闻线索复查";
    } else if (note.startsWith("核对公开名称")) {
      label = "核对企业名称";
    }
  }
  const lastEvent = activity.find(row => ["进度", "网页搜索", "研究执行", "逐企回收"].includes(row.kind));
  const lastAt = Math.max(updated, lastEvent?.time || 0);
  const seconds = Math.max(0, Math.floor((observedAt - lastAt) / 1000));
  const counts = Number.isSafeInteger(done) && Number.isSafeInteger(total)
    && total > 0 && done >= 0 && done <= total ? { done, total, unit } : null;
  return { label, counts, seconds, lastAt, stale: seconds >= 180 };
}
