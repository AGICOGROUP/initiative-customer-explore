export class AgentPolicyError extends Error {
  constructor() {
    super("平台拒绝处理本次输入（policy_invalid_prompt）");
    this.name = "AgentPolicyError";
  }
}

export function policyRejection(value: unknown) {
  const error = value && typeof value === "object"
    ? value as { message?: unknown; codex_error_info?: unknown; code?: unknown } : undefined;
  const message = typeof value === "string" ? value : error?.message;
  const code = error?.codex_error_info ?? error?.code;
  return typeof message === "string" &&
    /^invalid prompt\b/i.test(message.trim()) &&
    /\b(?:policy|policies)\b/i.test(message) &&
    (code === undefined || code === "invalid_prompt")
    ? new AgentPolicyError() : undefined;
}
