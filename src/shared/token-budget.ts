// Conservative UTF-8 byte-based token estimator and deterministic truncation helpers.

export const MAX_TOOL_TOKENS = 2500;

export function estimateTokens(payload: unknown): number {
  const text = typeof payload === "string" ? payload : JSON.stringify(payload);
  const bytes = Buffer.byteLength(text, "utf8");
  return Math.ceil(bytes / 3.5);
}

export function truncateString(value: string, maxLen: number): string {
  if (value.length <= maxLen) return value;
  if (maxLen <= 3) return value.slice(0, maxLen);
  return `${value.slice(0, maxLen - 3)}...`;
}

/**
 * Enforces a strict token ceiling on objects carrying an array field (such as violations or examples).
 * Mutates a shallow copy deterministically, setting meta.estimated_tokens and meta.truncated_count.
 */
export function enforceTokenBudget<T extends Record<string, unknown>>(
  payload: T,
  arrayKey: keyof T,
  maxTokens: number = MAX_TOOL_TOKENS,
): T {
  const clone: Record<string, unknown> = { ...payload };
  const rawList = Array.isArray(clone[arrayKey as string])
    ? [...(clone[arrayKey as string] as unknown[])]
    : [];
  const meta =
    clone.meta && typeof clone.meta === "object"
      ? { ...(clone.meta as Record<string, unknown>) }
      : { tool: "copygate", estimated_tokens: 0, truncated_count: 0 };

  let truncated = typeof meta.truncated_count === "number" ? meta.truncated_count : 0;
  clone[arrayKey as string] = rawList;
  clone.meta = meta;

  let tokens = estimateTokens(clone);
  while (tokens > maxTokens && rawList.length > 1) {
    rawList.pop();
    truncated += 1;
    meta.truncated_count = truncated;
    meta.estimated_tokens = tokens;
    tokens = estimateTokens(clone);
  }

  meta.truncated_count = truncated;
  meta.estimated_tokens = estimateTokens(clone);
  clone.meta = meta;
  return clone as T;
}
