import { describe, it, expect } from "vitest";
import {
  applyCompletedTurn,
  applyMessageTokens,
  applyMessageTools,
  deriveStats,
  emptyUsage,
  normalizeTokens,
  seedUsage,
  totalsSum,
  zeroTotals,
} from "../../src/webview/lib/sessionUsage";
import { estimateCost, pricingForModel } from "../../src/webview/lib/modelPricing";
import type { Message, MessagePart } from "../../src/shared/messages";

function msg(partial: Partial<Message> & { id: string }): Message {
  return { id: partial.id, type: partial.type ?? "assistant", ...partial } as Message;
}

describe("sessionUsage accumulator", () => {
  it("applyMessageTokens uses replace semantics per messageID", () => {
    const usage = emptyUsage();
    applyMessageTokens(usage, "m1", { input: 100, output: 20, reasoning: 5, cacheRead: 50, cacheWrite: 0 });
    expect(totalsSum(usage.tokens)).toBe(175);
    // Streaming grows the same message: only the delta is added.
    applyMessageTokens(usage, "m1", { input: 150, output: 30, reasoning: 5, cacheRead: 50, cacheWrite: 0 });
    expect(totalsSum(usage.tokens)).toBe(235);
    // Repeated identical report adds nothing.
    applyMessageTokens(usage, "m1", { input: 150, output: 30, reasoning: 5, cacheRead: 50, cacheWrite: 0 });
    expect(totalsSum(usage.tokens)).toBe(235);
    // A different message adds on top.
    applyMessageTokens(usage, "m2", { input: 10, output: 2, reasoning: 0, cacheRead: 0, cacheWrite: 0 });
    expect(totalsSum(usage.tokens)).toBe(247);
  });

  it("applyMessageTools uses replace semantics per messageID", () => {
    const usage = emptyUsage();
    applyMessageTools(usage, "m1", 3);
    expect(usage.toolCalls).toBe(3);
    applyMessageTools(usage, "m1", 5);
    expect(usage.toolCalls).toBe(5);
    applyMessageTools(usage, "m1", 5);
    expect(usage.toolCalls).toBe(5);
    applyMessageTools(usage, "m2", 2);
    expect(usage.toolCalls).toBe(7);
  });

  it("applyCompletedTurn dedupes by messageID and caps the turn list", () => {
    const usage = emptyUsage();
    applyCompletedTurn(usage, { messageID: "m1", durationMs: 1000, firstTokenMs: 200, ts: 100 });
    applyCompletedTurn(usage, { messageID: "m1", durationMs: 1000, firstTokenMs: 200, ts: 100 });
    expect(usage.requests).toBe(1);
    expect(usage.turns).toHaveLength(1);
    for (let i = 0; i < 520; i++) {
      applyCompletedTurn(usage, { messageID: "x" + i, durationMs: 10, firstTokenMs: undefined, ts: 200 + i });
    }
    expect(usage.requests).toBe(521);
    expect(usage.turns.length).toBe(500);
  });

  it("normalizeTokens fills missing subfields with zero", () => {
    expect(normalizeTokens({ input: 1, output: 2 })).toEqual({
      input: 1,
      output: 2,
      reasoning: 0,
      cacheRead: 0,
      cacheWrite: 0,
    });
    expect(normalizeTokens(undefined)).toBeUndefined();
    expect(zeroTotals()).toEqual({ input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 });
  });

  it("seedUsage picks up tokens, tools, turns, and model — idempotently", () => {
    const usage = emptyUsage();
    const messages: Message[] = [
      msg({
        id: "m1",
        type: "assistant",
        tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 50, write: 0 } },
        time: { created: 1000, completed: 4000, firstToken: 1500 },
        model: { providerID: "anthropic", modelID: "claude-sonnet-4.6" },
      }),
      msg({ id: "m2", type: "user", text: "hi", time: { created: 500 } }),
      msg({ id: "m3", type: "assistant", time: { created: 5000 } }), // streaming, no tokens/completed
    ];
    const partMap: { [messageID: string]: MessagePart[] } = {
      m1: [
        { id: "p1", type: "tool" } as MessagePart,
        { id: "p2", type: "tool" } as MessagePart,
        { id: "p3", type: "text", text: "x" } as MessagePart,
      ],
      m3: [{ id: "p4", type: "tool" } as MessagePart],
    };

    seedUsage(usage, messages, partMap);
    expect(totalsSum(usage.tokens)).toBe(175);
    expect(usage.toolCalls).toBe(3);
    expect(usage.requests).toBe(1);
    expect(usage.turns[0]).toEqual({
      messageID: "m1",
      durationMs: 3000,
      firstTokenMs: 500,
      ts: 4000,
    });
    expect(usage.model).toEqual({ providerID: "anthropic", modelID: "claude-sonnet-4.6" });

    // Re-seeding the same history changes nothing.
    const snapshot = JSON.parse(JSON.stringify(usage));
    seedUsage(usage, messages, partMap);
    expect(JSON.parse(JSON.stringify(usage))).toEqual(snapshot);

    // A later grow of m1's tokens (reconcile sees finalized numbers) moves
    // the total by the delta only.
    seedUsage(
      usage,
      [msg({ id: "m1", type: "assistant", tokens: { input: 120, output: 20, reasoning: 5, cache: { read: 50, write: 0 } }, time: { created: 1000, completed: 4000 } })],
      {},
    );
    expect(totalsSum(usage.tokens)).toBe(195);
    expect(usage.requests).toBe(1);
  });
});

describe("deriveStats", () => {
  it("computes averages, cache rate, throughput, latest-turn speed, and spark", () => {
    const usage = emptyUsage();
    // Turn 1: 4s duration, first token at 1s, 1000 tokens total.
    applyMessageTokens(usage, "m1", { input: 700, output: 200, reasoning: 100, cacheRead: 0, cacheWrite: 0 });
    applyCompletedTurn(usage, { messageID: "m1", durationMs: 4000, firstTokenMs: 1000, ts: 1000 });
    // Turn 2: 2s duration, no firstToken mark, 500 tokens, all cache reads.
    applyMessageTokens(usage, "m2", { input: 0, output: 0, reasoning: 0, cacheRead: 500, cacheWrite: 0 });
    applyCompletedTurn(usage, { messageID: "m2", durationMs: 2000, firstTokenMs: undefined, ts: 2000 });

    const stats = deriveStats(usage);
    expect(stats.totalTokens).toBe(1500);
    expect(stats.requests).toBe(2);
    expect(stats.avgTokensPerRequest).toBe(750);
    expect(stats.busyMs).toBe(6000);
    expect(stats.avgDurationMs).toBe(3000);
    expect(stats.longestTurnMs).toBe(4000);
    // cache hit rate: 500 / 1500
    expect(stats.cacheHitPct).toBeCloseTo(33.333, 2);
    // tokens per minute of busy time: 1500 / 0.1min
    expect(stats.tokensPerMinute).toBeCloseTo(15000, 5);
    // latest turn: 500 tokens over (2000 - 0) ms generation
    expect(stats.latest?.totalTokens).toBe(500);
    expect(stats.latest?.tokensPerSec).toBeCloseTo(250, 5);
    expect(stats.latest?.firstTokenMs).toBeUndefined();
    expect(stats.spark).toEqual([1000, 500]);
  });

  it("returns empty-ish stats for a fresh session", () => {
    const stats = deriveStats(emptyUsage());
    expect(stats.totalTokens).toBe(0);
    expect(stats.requests).toBe(0);
    expect(stats.avgTokensPerRequest).toBeUndefined();
    expect(stats.cacheHitPct).toBeUndefined();
    expect(stats.latest).toBeUndefined();
    expect(stats.spark).toEqual([]);
  });
});

describe("modelPricing", () => {
  it("matches known model ids", () => {
    expect(pricingForModel("claude-sonnet-4.6")?.label).toBe("Claude Sonnet 4.x");
    expect(pricingForModel("claude-opus-5.6")?.input).toBe(4);
    expect(pricingForModel("claude-fable-5.2")?.output).toBe(40);
    expect(pricingForModel("local/qwen-4-35b-a3b-splash")).toBeUndefined();
    expect(pricingForModel(undefined)).toBeUndefined();
  });

  it("estimates cost with reasoning as output and cache-read rates", () => {
    const pricing = pricingForModel("claude-sonnet-4.6")!;
    const cost = estimateCost(
      { input: 1e6, output: 1e6, reasoning: 1e6, cacheRead: 1e6, cacheWrite: 0 },
      pricing,
    );
    // 1 MTok input * $3 + 2 MTok output-rate * $15 + 1 MTok cache-read * $0.30
    expect(cost).toBeCloseTo(3 + 30 + 0.3, 6);
  });
});