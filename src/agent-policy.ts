export class AgentPolicyError extends Error {
  constructor(readonly scope: "request" | "task" = "request") {
    super("平台拒绝处理本次输入（policy_invalid_prompt）");
    this.name = "AgentPolicyError";
  }
}

export function policyRejection(value: unknown) {
  const error = value && typeof value === "object"
    ? value as { message?: unknown; codex_error_info?: unknown; code?: unknown; scope?: unknown; policy_scope?: unknown } : undefined;
  const message = typeof value === "string" ? value : error?.message;
  const code = error?.codex_error_info ?? error?.code;
  if (typeof message !== "string" || !/^invalid prompt\b/i.test(message.trim()) ||
      !/\b(?:policy|policies)\b/i.test(message) || (code !== undefined && code !== "invalid_prompt")) return;
  const taskScope = error?.policy_scope === "task" || error?.scope === "task" ||
    /\b(?:do not|must not|cannot) continue (?:this|the) (?:entire )?(?:task|workflow)\b|\b(?:the |this )?(?:entire|whole) (?:task|workflow) (?:is |has been )?(?:blocked|prohibited|rejected)\b/iu.test(message);
  return new AgentPolicyError(taskScope ? "task" : "request");
}
