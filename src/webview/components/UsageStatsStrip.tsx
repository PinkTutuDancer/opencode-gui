import { For, Show, createMemo } from "solid-js";
import { useSync } from "../state/sync";
import { deriveStats, type SessionUsage, type UsageStats } from "../lib/sessionUsage";
import { formatTokenCount } from "../lib/formatTokens";
import { estimateCost, pricingForModel } from "../lib/modelPricing";

/** Compact duration label: 850ms, 4.2s, 3m 20s, 1h 5m. */
function formatDuration(ms: number): string {
  if (ms < 1000) return Math.round(ms) + "ms";
  const s = ms / 1000;
  if (s < 60) return s.toFixed(s < 10 ? 1 : 0) + "s";
  const m = Math.floor(s / 60);
  const rem = Math.round(s % 60);
  if (m < 60) return m + "m " + rem + "s";
  const h = Math.floor(m / 60);
  return h + "h " + (m % 60) + "m";
}

function formatMoney(value: number): string {
  if (value > 0 && value < 0.01) return "<$0.01";
  return "$" + value.toFixed(2);
}

interface StripModel {
  stats: UsageStats;
  totals: SessionUsage["tokens"];
  model: SessionUsage["model"];
}

/**
 * Dim usage-stats line under the composer textarea: session token totals,
 * request count, averages, durations, cache hit rate, throughput, tool
 * calls, longest turn, an estimated cost chip, and a per-turn sparkline.
 * Everything is derived client-side from the session usage accumulator;
 * the strip hides itself until the session has data.
 */
export function UsageStatsStrip() {
  const sync = useSync();

  // The memo body reads deep into the usage proxy (tokens, turns, counted),
  // so in-place produce mutations re-run it — the store-proxy pitfall is
  // avoided by reading the fields inside the computation, not via a cached
  // top-level reference.
  const model = createMemo<StripModel | undefined>(() => {
    const usage = sync.sessionUsage();
    if (!usage) return undefined;
    const stats = deriveStats(usage);
    if (stats.totalTokens <= 0 && stats.requests <= 0) return undefined;
    return {
      stats,
      totals: { ...usage.tokens },
      model: usage.model ? { ...usage.model } : undefined,
    };
  });

  const pricing = createMemo(() => pricingForModel(model()?.model?.modelID));
  const cost = createMemo(() => {
    const m = model();
    const p = pricing();
    if (!m || !p) return undefined;
    return estimateCost(m.totals, p);
  });

  return (
    <Show when={model()}>
      {(m) => (
        <div class="usage-strip" role="status" aria-label="Session usage statistics">
          <span
            class="usage-strip__stat"
            title={
              "Total tokens this session — in " +
              formatTokenCount(m().totals.input) +
              " · out " +
              formatTokenCount(m().totals.output) +
              " · reasoning " +
              formatTokenCount(m().totals.reasoning) +
              " · cache read " +
              formatTokenCount(m().totals.cacheRead) +
              " · cache write " +
              formatTokenCount(m().totals.cacheWrite)
            }
          >
            Σ {formatTokenCount(m().stats.totalTokens)} tokens
          </span>
          <Sep />
          <span
            class="usage-strip__stat"
            title="Completed assistant turns (requests) this session"
          >
            {m().stats.requests} req
          </span>
          <Show when={m().stats.avgTokensPerRequest !== undefined}>
            <Sep />
            <span
              class="usage-strip__stat"
              title="Average tokens per request"
            >
              avg {formatTokenCount(m().stats.avgTokensPerRequest!)}/req
            </span>
          </Show>
          <Show when={m().stats.busyMs > 0}>
            <Sep />
            <span
              class="usage-strip__stat"
              title={
                "Total processing time across completed turns" +
                (m().stats.avgDurationMs !== undefined
                  ? " · avg " + formatDuration(m().stats.avgDurationMs) + "/req"
                  : "")
              }
            >
              {formatDuration(m().stats.busyMs)} busy
              <Show when={m().stats.avgDurationMs !== undefined}>
                {" "}
                (avg {formatDuration(m().stats.avgDurationMs!)})
              </Show>
            </span>
          </Show>
          <Show when={m().stats.latest}>
            {(latest) => (
              <>
                <Sep />
                <span
                  class="usage-strip__stat"
                  title={
                    "Latest turn" +
                    (latest().durationMs !== undefined
                      ? " — " + formatDuration(latest().durationMs)
                      : " (streaming)") +
                    (latest().firstTokenMs !== undefined
                      ? " · time-to-first-token " + formatDuration(latest().firstTokenMs)
                      : "") +
                    (latest().tokensPerSec !== undefined
                      ? " · " + Math.round(latest().tokensPerSec) + " tok/s generation"
                      : "")
                  }
                >
                  last{" "}
                  {latest().durationMs !== undefined
                    ? formatDuration(latest().durationMs)
                    : "…"}
                  <Show when={latest().tokensPerSec !== undefined}>
                    {" "}
                    @ {Math.round(latest().tokensPerSec!)} tok/s
                  </Show>
                </span>
              </>
            )}
          </Show>
          <Show when={m().stats.cacheHitPct !== undefined && m().stats.cacheHitPct! > 0}>
            <Sep />
            <span
              class="usage-strip__stat"
              title={
                "Cache-hit rate — cache-read share of all tokens (" +
                formatTokenCount(m().totals.cacheRead) +
                " of " +
                formatTokenCount(m().stats.totalTokens) +
                ")"
              }
            >
              cache {m().stats.cacheHitPct!.toFixed(0)}%
            </span>
          </Show>
          <Show when={m().stats.tokensPerMinute !== undefined}>
            <Sep />
            <span
              class="usage-strip__stat"
              title="Tokens per minute of processing time"
            >
              {formatTokenCount(m().stats.tokensPerMinute!)}/min
            </span>
          </Show>
          <Show when={m().stats.toolCalls > 0}>
            <Sep />
            <span
              class="usage-strip__stat"
              title="Tool calls made this session"
            >
              {m().stats.toolCalls} tools
            </span>
          </Show>
          <Show when={m().stats.longestTurnMs !== undefined && m().stats.longestTurnMs! > 0}>
            <Sep />
            <span
              class="usage-strip__stat"
              title="Longest turn duration this session"
            >
              longest {formatDuration(m().stats.longestTurnMs!)}
            </span>
          </Show>
          <Show when={cost() !== undefined || m().model}>
            <Sep />
            <span
              class="usage-strip__stat usage-strip__stat--cost"
              title={
                cost() !== undefined && pricing()
                  ? "Estimated cost at " +
                    pricing()!.label +
                    " list prices ($" +
                    pricing()!.input +
                    " in / $" +
                    pricing()!.output +
                    " out / $" +
                    pricing()!.cacheRead +
                    " cache-read per MTok; reasoning billed as output). Estimate only."
                  : "No pricing data for " +
                    (m().model?.modelID ?? "unknown model") +
                    " — local/unknown models estimate $0."
              }
            >
              ~{cost() !== undefined ? formatMoney(cost()!) : "$0"}
            </span>
          </Show>
          <Show when={m().stats.spark.length > 1}>
            <span
              class="usage-strip__spark"
              title={
                "Tokens per turn, last " +
                m().stats.spark.length +
                " turns (peak " +
                formatTokenCount(Math.max(...m().stats.spark)) +
                ")"
              }
            >
              <Sparkline values={m().stats.spark} />
            </span>
          </Show>
        </div>
      )}
    </Show>
  );
}

function Sep() {
  return <span class="usage-strip__sep" aria-hidden="true">·</span>;
}

/** Tiny inline bar chart of per-turn token totals. */
function Sparkline(props: { values: number[] }) {
  const bars = createMemo(() => {
    const values = props.values;
    const max = Math.max(1, ...values);
    const width = 80;
    const slot = width / Math.max(1, values.length);
    return values.map((value, index) => {
      const height = Math.max(1, (value / max) * 12);
      return {
        x: index * slot,
        y: 14 - height,
        w: Math.max(1, slot - 0.5),
        h: height,
      };
    });
  });
  return (
    <svg class="usage-strip__spark-svg" viewBox="0 0 80 14" width="80" height="14" aria-hidden="true">
      <For each={bars()}>
        {(bar) => (
          <rect x={bar.x} y={bar.y} width={bar.w} height={bar.h} rx="0.5" fill="currentColor" />
        )}
      </For>
    </svg>
  );
}