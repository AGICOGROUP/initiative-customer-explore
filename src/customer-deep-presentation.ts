import { contactFillFailure } from "./workbench-presentation";

const contactFillLabels = {
  website: "官网",
  officeEmail: "公司官方邮箱",
  keyContact: "关键联系人本人直联",
};
export type ContactFillGap = keyof typeof contactFillLabels;
export type ContactFillQualification = { missing: ContactFillGap[]; eligible: boolean };

export function contactFillGapLabel(fill?: ContactFillQualification) {
  return fill?.missing.map(field => contactFillLabels[field]).join("、") ?? "";
}

export type FollowUpJob = {
  id: string;
  status: "queued" | "running" | "completed" | "incomplete" | "failed";
  rounds?: number;
  maxRounds?: number;
  autoContinuing?: boolean;
  changedFields: string[];
  error?: string;
};

export type FollowUpState = {
  enabled?: boolean;
  revision?: number | string;
  job?: FollowUpJob | null;
  contactFill?: ContactFillQualification;
  completeness?: {filled: number; total: number; percent: number; missing: string[]};
};

export const deepResearchActive = (job?: FollowUpJob | null) =>
  job?.status === "queued" || job?.status === "running";

export function deepResearchMessage(job?: FollowUpJob | null) {
  if (job?.status === "queued") return "深度挖掘等待执行";
  if (job?.status === "running") return "深度挖掘进行中";
  if (job?.status === "failed") return contactFillFailure;
  if (job?.status === "incomplete")
    return job.changedFields?.length ? "已部分补齐：" + job.changedFields.join("、") : "本次未补齐";
  if (job?.status === "completed")
    return job.changedFields?.length ? "已补齐：" + job.changedFields.join("、") : "本次未新增已核实资料";
  return "";
}



export function contactFillStatus(state?: FollowUpState) {
  const job = state?.job;
  const fill = state?.contactFill;
  const changed = job?.changedFields?.join("、");
  const missing = contactFillGapLabel(fill);
  const rounds = job?.maxRounds && job.rounds !== undefined ? `已查 ${job.rounds}/${job.maxRounds} 轮` : "";
  if (job?.status === "queued") return [
    job.autoContinuing ? "等待自动继续" : "等待补齐", job.autoContinuing && rounds,
    changed && "已补：" + changed, missing && "缺：" + missing,
  ].filter(Boolean).join(" · ");
  if (job?.status === "running")
    return ["补齐中", rounds, changed && "已补：" + changed, missing && "还缺：" + missing].filter(Boolean).join(" · ");
  if (job?.status === "failed") return contactFillFailure;
  if (fill && !fill.missing.length) return "三项资料已齐全";
  const outcome = job?.status === "incomplete" || (job?.status === "completed" && missing) ?
      (changed ? "已部分补齐：" + changed : "本次未补齐") : deepResearchMessage(job);
  const reason = job?.status === "incomplete"
    ? job.error?.startsWith("本次作业累计执行预算已用完") ? "执行时间已用完，仍有方向待查"
      : job.error?.startsWith("剩余缺项的可用检索路线已查过") ? "可用方向已查完"
      : job.error?.includes("其余路线尚未查完") ? "调查中断，仍有方向待查" : ""
    : "";
  return [outcome, reason, (outcome && rounds), missing && (outcome ? "还缺：" : "缺：") + missing]
    .filter(Boolean).join(" · ");
}
