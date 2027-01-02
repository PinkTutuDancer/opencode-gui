import type { Message, MessagePart, MessageTokens } from "../../shared/messages";

/**
 * Per-session usage accumulator powering the composer stats strip.
 *
 * The chat store keeps only the last 100 messages per session, so totals
 * that must survive pruning are tracked here separately: every message's
 * tokens and tool count are recorded once (replace semantics per messageID,
 * cumulative totals move by the delta), and completed turns are appended to
 * a bounded record list. Seeding from loaded history is idempotent, so
 * bootstrap and turn-end reconciles can re-run safely.
 */

export interface SessionUsageTotals {
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
}

/** One completed assistant turn, for durations and the sparkline. */
export interface TurnRecord {
  messageID: string;
  /** completed - created; undefined while the turn is still streaming. */
  durationMs: number | undefined;
  /** firstToken - created; undefined when the server omits the mark. */
  firstTokenMs: number | undefined;
  /** Completion timestamp (epoch ms), newest last. */
  ts: number;
}

export interface SessionUsage {
  /** Cumulative token totals across the whole session (prune-proof). */
  tokens: SessionUsageTotals;
  /** Last counted tokens per messageID — the delta basis for updates. */
  counted: { [messageID: string]: SessionUsageTotals };
  /** Completed assistant turns (requests). */
  requests: number;
  toolCalls: number;
  countedTools: { [messageID: string]: number };
  /** Completed turn records, newest last, capped at TURN_CAP. */
  turns: TurnRecord[];
  /** messageIDs already recorded as turns (dedupe across seeds/events). */
  turnSeen: { [messageID: string]: true };
  /** Latest model the server reported for this session's messages. */
  model: { providerID?: string; modelID?: string } | undefined;
}

/** Turn records kept for averages/sparkline; totals never trim. */
export const TURN_CAP = 500;

export function zeroTotals(): SessionUsageTotals {
  return { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 };
}

export function emptyUsage(): SessionUsage {
  return {
    tokens: zeroTotals(),
    counted: {},
    requests: 0,
    toolCalls: 0,
    countedTools: {},
    turns: [],
    turnSeen: {},
    model: undefined,
  };
}

export function totalsSum(t: SessionUsageTotals): number {
  return t.input + t.output + t.reasoning + t.cacheRead + t.cacheWrite;
}

/** Normalize wire token shapes (missing subfields become zero). */
export function normalizeTokens(t: MessageTokens | undefined | null): SessionUsageTotals | undefined {
  if (!t) return undefined;
  return {
    input: t.input ?? 0,
    output: t.output ?? 0,
    reasoning: t.reasoning ?? 0,
    cacheRead: t.cache?.read ?? 0,
    cacheWrite: t.cache?.write ?? 0,
  };
}

/**
 * Record a message's tokens with replace semantics: the latest report for a
 * messageID wins and the cumulative total moves by the delta, so repeated
 * message.updated events during streaming never double-count.
 */
export function applyMessageTokens(
  usage: SessionUsage,
  messageID: string,
  tokens: SessionUsageTotals,
): void {
  const prev = usage.counted[messageID];
  const base = prev ?? zeroTotals();
  usage.tokens.input += tokens.input - base.input;
  usage.tokens.output += tokens.output - base.output;
  usage.tokens.reasoning += tokens.reasoning - base.reasoning;
  usage.tokens.cacheRead += tokens.cacheRead - base.cacheRead;
  usage.tokens.cacheWrite += tokens.cacheWrite - base.cacheWrite;
  usage.counted[messageID] = tokens;
}

/** Record a message's tool-part count with replace semantics. */
export function applyMessageTools(
  usage: SessionUsage,
  messageID: string,
  count: number,
): void {
  const prev = usage.countedTools[messageID] ?? 0;
  usage.toolCalls += count - prev;
  usage.countedTools[messageID] = count;
}

/** Record a completed turn once (idempotent per messageID). */
export function applyCompletedTurn(usage: SessionUsage, record: TurnRecord): void {
  if (usage.turnSeen[record.messageID]) return;
  usage.turnSeen[record.messageID] = true;
  usage.turns.push(record);
  if (usage.turns.length > TURN_CAP) {
    usage.turns.splice(0, usage.turns.length - TURN_CAP);
  }
  usage.requests += 1;
}

/**
 * Seed the accumulator from loaded history (bootstrap / turn-end reconcile).
 * Idempotent: token and tool counts use replace semantics and turns dedupe
 * by messageID, so re-running after live events never double-counts.
 */
export function seedUsage(
  usage: SessionUsage,
  messages: Message[],
  partMap: { [messageID: string]: MessagePart[] },
): void {
  for (const msg of messages) {
    if (msg.type !== "assistant") continue;
    const tokens = normalizeTokens(msg.tokens);
    if (tokens && totalsSum(tokens) > 0) {
      applyMessageTokens(usage, msg.id, tokens);
    }
    const tools = (partMap[msg.id] ?? []).filter((p) => p.type === "tool").length;
    if (tools > 0) applyMessageTools(usage, msg.id, tools);
    if (msg.model) usage.model = msg.model;
    const created = msg.time?.created;
    const completed = msg.time?.completed;
    if (
      created !== undefined &&
      completed !== undefined &&
      completed >= created
    ) {
      applyCompletedTurn(usage, {
        messageID: msg.id,
        durationMs: completed - created,
        firstTokenMs:
          msg.time?.firstToken !== undefined ? msg.time.firstToken - created : undefined,
        ts: completed,
      });
    }
  }
}

export interface UsageStats {
  totalTokens: number;
  requests: number;
  toolCalls: number;
  avgTokensPerRequest: number | undefined;
  avgDurationMs: number | undefined;
  /** Sum of completed turn durations (busy time). */
  busyMs: number;
  longestTurnMs: number | undefined;
  /** Cache-read share of total tokens, 0-100. */
  cacheHitPct: number | undefined;
  /** Tokens per minute of busy time. */
  tokensPerMinute: number | undefined;
  latest:
    | {
        durationMs: number | undefined;
        firstTokenMs: number | undefined;
        tokensPerSec: number | undefined;
        totalTokens: number;
      }
    | undefined;
  /** Per-turn token totals, oldest first, last SPARK_TURNS entries. */
  spark: number[];
}

export const SPARK_TURNS = 40;

/** Derive everything the stats strip displays from the accumulator. */
export function deriveStats(usage: SessionUsage): UsageStats {
  const totalTokens = totalsSum(usage.tokens);
  const requests = usage.requests;

  let busyMs = 0;
  let longestTurnMs: number | undefined;
  for (const turn of usage.turns) {
    if (turn.durationMs === undefined) continue;
    busyMs += turn.durationMs;
    if (longestTurnMs === undefined || turn.durationMs > longestTurnMs) {
      longestTurnMs = turn.durationMs;
    }
  }

  const latestTurn = usage.turns[usage.turns.length - 1];
  let latest: UsageStats["latest"];
  if (latestTurn) {
    const turnTokens = usage.counted[latestTurn.messageID];
    const latestTotal = turnTokens ? totalsSum(turnTokens) : 0;
    const generationMs =
      latestTurn.durationMs !== undefined
        ? Math.max(1, latestTurn.durationMs - (latestTurn.firstTokenMs ?? 0))
        : undefined;
    latest = {
      durationMs: latestTurn.durationMs,
      firstTokenMs: latestTurn.firstTokenMs,
      tokensPerSec:
        generationMs !== undefined && latestTotal > 0
          ? (latestTotal / generationMs) * 1000
          : undefined,
      totalTokens: latestTotal,
    };
  }

  const spark = usage.turns.slice(-SPARK_TURNS).map((turn) => {
    const t = usage.counted[turn.messageID];
    return t ? totalsSum(t) : 0;
  });

  return {
    totalTokens,
    requests,
    toolCalls: usage.toolCalls,
    avgTokensPerRequest: requests > 0 ? totalTokens / requests : undefined,
    avgDurationMs: requests > 0 && busyMs > 0 ? busyMs / requests : undefined,
    busyMs,
    longestTurnMs,
    cacheHitPct:
      totalTokens > 0 ? (usage.tokens.cacheRead / totalTokens) * 100 : undefined,
    tokensPerMinute: busyMs > 0 ? totalTokens / (busyMs / 60000) : undefined,
    latest,
    spark,
  };
}