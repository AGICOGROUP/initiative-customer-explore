export const contactFillFailure = "补齐失败";

const executionDiagnostic = /deep[\s_.-]*seek|code[\s_.-]*x|(?:chat[\s_.-]*)?g[\s_.-]*p[\s_.-]*t|\bopen[\s_-]*ai\b|\b(?:terra|sol|astra|luna)[-\s]*\d|\b(?:o[134](?:-mini)?|claude|gemini|qwen|llama|mistral)(?:[-_. ]*\d|\b)|\b(?:HTTP\s*\d{3}|API[_ -]?KEY|Bearer|TypeError|SyntaxError|TimeoutError|ENOTFOUND|ECONNRESET|invalid_json_schema|stack trace|provider-status|response-json)\b|\bsk-\S+|workspace routing|\.codex[\\/]|(?:执行|读取|连接|接口|校验)(?:错误|异常|失败)|执行器超时/iu;

// Only for workflow notes, never for source quotations or company data.
export function workbenchNote(value?: string, fallback = "技术详情已留存") {
  const structuredReplyError = /\b(?:invalid|malformed|unexpected|unparseable)\s+(?:output\s+)?json\b|\bJSON\s*(?:解析(?:错误|失败)|(?:格式|结构)(?:错误|无效|异常)|回执(?:异常|失败)|parse (?:error|failed))|(?:无效|非法|未返回合法|没有返回合法|无法解析(?:的)?)\s*JSON\b|(?:模型|回执|服务端)(?:输出|响应|返回|校验)(?:无效|异常|失败)|执行(?:细节|调用)不可用/iu;
  return value && (executionDiagnostic.test(value) || structuredReplyError.test(value)) ? fallback : value ?? "";
}

const events: Record<string, string> = {
  codex: "收到执行回执", stage: "调查阶段更新", search: "检索公开资料", usage: "记录执行用量",
  source_error: "暂未取得来源正文", customer: "更新候选企业", pro_company_saved: "已保存企业档案",
  discovery: "更新发现进度", target_progress: "更新达标数量", workflow_selected: "已选择调查流程",
  skill: "调查规则已加载", transfer: "交付文件状态已更新", research_finished: "调查阶段已结束",
  finish: "任务状态已结算", excluded: "已筛除不符合条件的候选", customer_error: "该候选调查未完成",
  pro_error: "调查中断，已保存的档案保留", discovery_policy_rejected: "该批资料未继续处理",
  discovery_retry: "正在重试该批调查", discovery_connection_exhausted: "该批连接仍不可用",
  discovery_attempt_error: "该批调查未完成", discovery_reserve_parked: "备用候选未启动逐家调查",
};

export function workbenchEvent(kind: string) {
  return Object.hasOwn(events, kind) ? events[kind] : "执行进度已记录";
}

export function workbenchStage(stage: string) {
  if (stage === "已领取") return stage;
  const batch = stage.match(/第\s*(\d{1,6})\s*批/u)?.[1];
  const phase = /核验与档案写回/.test(stage) ? "核验原文与写回档案" : "调查进行中";
  return batch ? `${phase} · 第 ${batch} 批` : phase;
}

export function workbenchRunOutcome(status: string, summary: string) {
  if (status === "failed") return "本次调查未完成。";
  if (status === "cancelled") return "任务已取消，已保存的资料仍可查看。";
  if (status === "completed") return "本次调查已结束，结果可在客户卡片中查看。";
  if (status !== "partial") return "";
  if (/连续\s*(?:\d+|[五六])\s*(?:个)?(?:已完成)?批次.*(?:没有|未|无)新增/u.test(summary)) return "连续多个批次没有新增企业档案，已结束发现并交付本次结果。";
  if (summary.includes("返回的独立来源方向已查完或未提供后续方向")) return "可用的独立来源方向已查完或未提供后续方向，已交付本次结果。";
  if (/时间已到|时间上限|时间预算已用完/u.test(summary)) return "达到任务时间上限，已交付本次保存的结果。";
  return "本次调查部分完成，已保存的结果可在客户卡片中查看。";
}
