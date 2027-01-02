import type { SessionUsageTotals } from "./sessionUsage";

/**
 * Per-model pricing for the usage strip's cost-estimate chip, in USD per
 * million tokens (Anthropic list prices, Jan 2027). Reasoning tokens are
 * billed at the output rate; cache writes at 1.25x the input rate (5m
 * cache); cache reads at the model's cache-hit rate. Models with no entry
 * (local engines, unknown ids) estimate $0 and say so in the tooltip.
 */
export interface ModelPricing {
  input: number;
  output: number;
  cacheRead: number;
  label: string;
}

const PRICING_TABLE: Array<{ match: RegExp; pricing: Omit<ModelPricing, "label"> }> = [
  { match: /fable-5\.2|mythos-5\.2/i, pricing: { input: 8, output: 40, cacheRead: 0.2 } },
  { match: /fable-5\.1|mythos-5\.1/i, pricing: { input: 10, output: 50, cacheRead: 0.25 } },
  { match: /opus-5\.6|opus-5\.5/i, pricing: { input: 4, output: 20, cacheRead: 0.2 } },
  { match: /opus-5(?!\.)/i, pricing: { input: 5, output: 25, cacheRead: 0.5 } },
  { match: /opus-4\.[5-8]/i, pricing: { input: 5, output: 25, cacheRead: 0.5 } },
  { match: /sonnet-5\.6|sonnet-5\.5/i, pricing: { input: 2, output: 10, cacheRead: 0.1 } },
  { match: /sonnet-5(?!\.)/i, pricing: { input: 2, output: 10, cacheRead: 0.2 } },
  { match: /sonnet-4/i, pricing: { input: 3, output: 15, cacheRead: 0.3 } },
  { match: /haiku-5\.5/i, pricing: { input: 0.5, output: 2.5, cacheRead: 0.05 } },
  { match: /haiku-4\.5/i, pricing: { input: 1, output: 5, cacheRead: 0.1 } },
];

const LABELS: Array<{ match: RegExp; label: string }> = [
  { match: /fable-5\.2|mythos-5\.2/i, label: "Claude Fable 5.2" },
  { match: /fable-5\.1|mythos-5\.1/i, label: "Claude Fable 5.1" },
  { match: /opus-5\.6|opus-5\.5/i, label: "Claude Opus 5.6" },
  { match: /opus-5(?!\.)/i, label: "Claude Opus 5" },
  { match: /opus-4\.[5-8]/i, label: "Claude Opus 4.x" },
  { match: /sonnet-5\.6|sonnet-5\.5/i, label: "Claude Sonnet 5.6" },
  { match: /sonnet-5(?!\.)/i, label: "Claude Sonnet 5" },
  { match: /sonnet-4/i, label: "Claude Sonnet 4.x" },
  { match: /haiku-5\.5/i, label: "Claude Haiku 5.5" },
  { match: /haiku-4\.5/i, label: "Claude Haiku 4.5" },
];

/** Look up pricing for a model id; undefined when the table has no entry. */
export function pricingForModel(modelID: string | undefined): ModelPricing | undefined {
  if (!modelID) return undefined;
  for (const row of PRICING_TABLE) {
    if (row.match.test(modelID)) {
      const label = LABELS.find((l) => l.match.test(modelID))?.label ?? modelID;
      return { ...row.pricing, label };
    }
  }
  return undefined;
}

/**
 * Estimated USD cost for token totals at the given pricing. Reasoning rides
 * the output rate; cache writes at 1.25x input; cache reads at the hit rate.
 */
export function estimateCost(
  totals: SessionUsageTotals,
  pricing: ModelPricing,
): number {
  return (
    (totals.input * pricing.input +
      (totals.output + totals.reasoning) * pricing.output +
      totals.cacheRead * pricing.cacheRead +
      totals.cacheWrite * pricing.input * 1.25) /
    1e6
  );
}