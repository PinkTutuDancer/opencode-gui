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