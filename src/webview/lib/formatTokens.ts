import type { MessageTokens } from "../../shared/messages";

/**
 * Compact token-count formatting for UI chips: 850 -> "850",
 * 12_500 -> "12.5k", 1_250_000 -> "1.3M". Trailing ".0" is trimmed so
 * 10_000 reads "10k".
 */
export function formatTokenCount(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "0";
  if (value < 1000) return String(Math.round(value));
  if (value < 1_000_000) return trimDecimal(value / 1000) + "k";
  return trimDecimal(value / 1_000_000) + "M";
}

function trimDecimal(scaled: number): string {
  const text = scaled.toFixed(1);
  return text.endsWith(".0") ? text.slice(0, -2) : text;
}

/** Total tokens for one message (input + output + reasoning + cache r/w). */
export function messageTokenTotal(tokens: MessageTokens | undefined): number {
  if (!tokens) return 0;
  return (
    (tokens.input ?? 0) +
    (tokens.output ?? 0) +
    (tokens.reasoning ?? 0) +
    (tokens.cache?.read ?? 0) +
    (tokens.cache?.write ?? 0)
  );
}

/**
 * Full breakdown label for tooltips: "in 10k · out 2.5k · reasoning 1k ·
 * cache read 8k · cache write 1k". Zero-valued sections are omitted; cache
 * only appears when the server reported cache usage.
 */
export function tokenBreakdownLabel(tokens: MessageTokens | undefined): string {
  if (!tokens) return "";
  const parts: string[] = [];
  const push = (label: string, value: number | undefined) => {
    if (value && value > 0) parts.push(label + " " + formatTokenCount(value));
  };
  push("in", tokens.input);
  push("out", tokens.output);
  push("reasoning", tokens.reasoning);
  push("cache read", tokens.cache?.read);
  push("cache write", tokens.cache?.write);
  return parts.join(" · ");
}