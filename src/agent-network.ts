import { setTimeout as delay } from "node:timers/promises";

export function transientAgentConnectionError(error: unknown, allowRateLimit = false) {
  const message = String(error);
  if (/\b(?:401|403)\b|unauthorized|forbidden|insufficient.quota|quota.exceeded|billing.hard.limit|invalid.api.key|invalid_json_schema|text\.format\.schema/iu.test(message))
    return false;
  if (!allowRateLimit && /\b429\b|rate.limit|throttl/iu.test(message)) return false;
  return /workspace routing discovery failed|MCP startup failed.{0,240}handshak|selected model is at capacity|\b(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|EPIPE)\b|socket hang up|network error|connection (?:reset|closed|timed out)|stream disconnected before completion|peer closed connection without sending TLS close_notify|error sending request|HTTP (?:408|429|50[0234])\b/iu.test(message);
}

export async function retryUnsubmitted<T>(options: {
  read: () => Promise<T | undefined>;
  submit: () => Promise<T>;
  retryable: (error: unknown) => boolean;
  onRetry: (attempt: number, error: unknown) => Promise<void>;
  signal: AbortSignal;
  delays?: readonly number[];
}): Promise<{ value: T; fresh: boolean }> {
  const { read, submit, retryable, onRetry, signal, delays = [1500, 4500] } = options;
  for (let attempt = 0;; attempt++) {
    signal.throwIfAborted();
    const archived = await read();
    signal.throwIfAborted();
    if (archived !== undefined) return { value: archived, fresh: false };
    try {
      return { value: await submit(), fresh: true };
    } catch (error) {
      signal.throwIfAborted();
      if (attempt >= delays.length || !retryable(error)) throw error;
      await onRetry(attempt + 1, error);
      await delay(delays[attempt], undefined, { signal });
    }
  }
}
