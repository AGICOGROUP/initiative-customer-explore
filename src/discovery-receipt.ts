export const discoveryReceiptMessages = {
  process_exit: "Codex 已开始但在交卷前意外退出",
  missing: "没有结构化研究结果",
  no_search: "该调查阶段没有可核对的网页检索记录",
  no_queries: "发现阶段未交付实际查询",
  invalid_json: "发现阶段交卷不是有效的 JSON",
  invalid_fields: "发现阶段交卷字段不符合约定",
} as const;

export type DiscoveryReceiptReason = keyof typeof discoveryReceiptMessages;

export class DiscoveryReceiptError extends Error {
  constructor(readonly reason: DiscoveryReceiptReason) {
    super(discoveryReceiptMessages[reason]);
  }
}

// Older checkpoints recorded the agent's text only. Match output-stage
// failures, never a request/schema error or arbitrary subprocess stderr.
export function legacyDiscoveryReceiptReason(error: string | undefined): DiscoveryReceiptReason | undefined {
  if (!error) return;
  for (const [reason, message] of Object.entries(discoveryReceiptMessages))
    if (error === "Error: " + message) return reason as DiscoveryReceiptReason;
  if (/^SyntaxError: (?:Unexpected (?:token|end of JSON input)|Expected .*(?:JSON|position)|Unterminated string in JSON)/u.test(error))
    return "invalid_json";
  if (error.startsWith("ZodError: [")) return "invalid_fields";
}
