import { describe, it, expect } from "vitest";
import { createStore } from "solid-js/store";
import { applyEvent, type EventHandlerContext } from "../../src/webview/state/eventHandlers";
import { createEmptyState } from "../../src/webview/state/types";
import type { Event } from "../../src/webview/types";
import {
  formatTokenCount,
  messageTokenTotal,
  tokenBreakdownLabel,
} from "../../src/webview/lib/formatTokens";

/**
 * Per-message token usage: the server reports tokens on assistant message
 * info; the webview must keep them on the stored message so the chat can
 * render a tokens-used counter. Mirrors the harness in
 * execution-failed.test.ts (normalized events carry `properties`).
 */
function makeContext() {
  const [store, setStore] = createStore(createEmptyState());
  const ctx: EventHandlerContext = {
    store,
    setStore,
    currentSessionId: () => "ses_1",
    messageToSession: new Map(),
    sessionIdleCallbacks: new Set(),
  };
  return { store, ctx };
}

describe("message.updated token carry-over", () => {
  it("stores token usage on the assistant message", () => {
    const { store, ctx } = makeContext();
    const event = {
      type: "message.updated",
      properties: {
        info: {
          id: "msg_tok_1",
          role: "assistant",
          sessionID: "ses_1",
          time: { created: 1, completed: 2 },
          tokens: { input: 1200, output: 340, reasoning: 50, cache: { read: 800, write: 100 } },
        },
      },
    } as unknown as Event;

    applyEvent(event, ctx);

    const msg = store.message["ses_1"]?.find((m) => m.id === "msg_tok_1");
    expect(msg?.tokens).toEqual({
      input: 1200,
      output: 340,
      reasoning: 50,
      cache: { read: 800, write: 100 },
    });
    // The context indicator keeps working off the same event.
    expect(store.contextInfo?.usedTokens).toBe(1200 + 340 + 50 + 800 + 100);
  });

  it("normalizes missing token subfields to zero", () => {
    const { store, ctx } = makeContext();
    const event = {
      type: "message.updated",
      properties: {
        info: {
          id: "msg_tok_2",
          role: "assistant",
          sessionID: "ses_1",
          time: { created: 1 },
          tokens: { input: 10, output: 5 },
        },
      },
    } as unknown as Event;

    applyEvent(event, ctx);

    const msg = store.message["ses_1"]?.find((m) => m.id === "msg_tok_2");
    expect(msg?.tokens).toEqual({ input: 10, output: 5, reasoning: 0, cache: undefined });
  });

  it("does not attach tokens to user messages", () => {
    const { store, ctx } = makeContext();
    const event = {
      type: "message.updated",
      properties: {
        info: {
          id: "msg_tok_3",
          role: "user",
          sessionID: "ses_1",
          time: { created: 1 },
          tokens: { input: 5, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
        },
      },
    } as unknown as Event;

    applyEvent(event, ctx);

    const msg = store.message["ses_1"]?.find((m) => m.id === "msg_tok_3");
    expect(msg?.tokens).toBeUndefined();
  });
});

describe("message.updated usage accumulator wiring", () => {
  it("records tokens, a completed turn, and the model in sessionUsage", () => {
    const { store, ctx } = makeContext();
    const event = {
      type: "message.updated",
      properties: {
        info: {
          id: "msg_use_1",
          role: "assistant",
          sessionID: "ses_1",
          time: { created: 1000, completed: 5000, firstToken: 1800 },
          tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 50, write: 0 } },
          modelID: "claude-sonnet-4.6",
          providerID: "anthropic",
        },
      },
    } as unknown as Event;

    applyEvent(event, ctx);

    const usage = store.sessionUsage["ses_1"];
    expect(usage).toBeDefined();
    expect(usage!.tokens.input).toBe(100);
    expect(usage!.tokens.cacheRead).toBe(50);
    expect(usage!.requests).toBe(1);
    expect(usage!.turns[0]).toEqual({
      messageID: "msg_use_1",
      durationMs: 4000,
      firstTokenMs: 800,
      ts: 5000,
    });
    expect(usage!.model).toEqual({ providerID: "anthropic", modelID: "claude-sonnet-4.6" });
    // The wire message carries tokens + model too.
    const msg = store.message["ses_1"]?.find((m) => m.id === "msg_use_1");
    expect(msg?.tokens?.input).toBe(100);
    expect(msg?.model?.modelID).toBe("claude-sonnet-4.6");
  });

  it("moves totals by the delta when the same message grows", () => {
    const { store, ctx } = makeContext();
    const base = {
      id: "msg_use_2",
      role: "assistant",
      sessionID: "ses_1",
      time: { created: 1000 },
    };
    applyEvent(
      {
        type: "message.updated",
        properties: { info: { ...base, tokens: { input: 100, output: 10, reasoning: 0, cache: { read: 0, write: 0 } } } },
      } as unknown as Event,
      ctx,
    );
    applyEvent(
      {
        type: "message.updated",
        properties: { info: { ...base, tokens: { input: 250, output: 30, reasoning: 0, cache: { read: 0, write: 0 } } } },
      } as unknown as Event,
      ctx,
    );
    const usage = store.sessionUsage["ses_1"];
    expect(usage!.tokens.input).toBe(250);
    expect(usage!.tokens.output).toBe(30);
    expect(usage!.requests).toBe(0); // still streaming, no completed mark
  });

  it("records the completed turn only once across repeated updates", () => {
    const { store, ctx } = makeContext();
    const info = {
      id: "msg_use_3",
      role: "assistant",
      sessionID: "ses_1",
      time: { created: 1000, completed: 3000 },
      tokens: { input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
    };
    applyEvent({ type: "message.updated", properties: { info } } as unknown as Event, ctx);
    applyEvent({ type: "message.updated", properties: { info } } as unknown as Event, ctx);
    const usage = store.sessionUsage["ses_1"];
    expect(usage!.requests).toBe(1);
    expect(usage!.turns).toHaveLength(1);
    expect(usage!.tokens.input).toBe(10);
  });
});

describe("formatTokens helpers", () => {
  it("formats compact token counts", () => {
    expect(formatTokenCount(0)).toBe("0");
    expect(formatTokenCount(850)).toBe("850");
    expect(formatTokenCount(999)).toBe("999");
    expect(formatTokenCount(1000)).toBe("1k");
    expect(formatTokenCount(12500)).toBe("12.5k");
    expect(formatTokenCount(10000)).toBe("10k");
    expect(formatTokenCount(1250000)).toBe("1.3M");
  });

  it("sums message token totals including cache usage", () => {
    expect(
      messageTokenTotal({
        input: 100,
        output: 20,
        reasoning: 5,
        cache: { read: 7, write: 3 },
      }),
    ).toBe(135);
    expect(messageTokenTotal(undefined)).toBe(0);
    expect(messageTokenTotal({ input: 1, output: 2 })).toBe(3);
  });

  it("builds a breakdown label omitting zero sections", () => {
    expect(
      tokenBreakdownLabel({
        input: 1200,
        output: 340,
        reasoning: 0,
        cache: { read: 800, write: 0 },
      }),
    ).toBe("in 1.2k · out 340 · cache read 800");
    expect(tokenBreakdownLabel(undefined)).toBe("");
  });
});