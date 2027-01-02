/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { RGBA } from "@opentui/core"
import { testRender } from "@opentui/solid"
import type { Context, ExperimentalProviderSessionCacheState } from "@opencode/plugin/tui/context"
import { createSignal } from "solid-js"
import { SidebarContext } from "../../src/feature-plugins/sidebar/context"
import { providerUiRegistry } from "../../src/plugin/provider-ui"

function context(options?: { cost?: number; tokens?: number }) {
  const color = RGBA.fromInts(200, 200, 200)
  return {
    theme: { text: { base: color, muted: color } },
    data: {
      session: {
        get: () => ({ location: { directory: "/workspace" } }),
        cost: () => options?.cost ?? 0,
        message: {
          list: () =>
            options?.tokens
              ? [
                  {
                    id: "message",
                    type: "assistant",
                    model: { providerID: "provider", id: "model" },
                    tokens: {
                      input: options.tokens,
                      output: 0,
                      reasoning: 0,
                      cache: { read: 0, write: 0 },
                    },
                  },
                ]
              : [],
        },
      },
      location: {
        model: { list: () => [] },
      },
    },
  } as unknown as Context
}

test("sidebar omits context before usage is available", async () => {
  const app = await testRender(() => <SidebarContext context={context()} sessionID="session" />, {
    width: 42,
    height: 8,
  })

  try {
    await app.renderOnce()
    expect(app.captureCharFrame()).not.toContain("Context")
    expect(app.captureCharFrame()).not.toContain("Not measured")
  } finally {
    app.renderer.destroy()
  }
})

test("sidebar shows available context usage", async () => {
  const app = await testRender(() => <SidebarContext context={context({ tokens: 1234 })} sessionID="session" />, {
    width: 42,
    height: 8,
  })

  try {
    await app.renderOnce()
    expect(app.captureCharFrame()).toContain("Context")
    expect(app.captureCharFrame()).toContain("1,234 tokens")
  } finally {
    app.renderer.destroy()
  }
})

test("sidebar shows cold start, warm cache hit %, and subagent spend breakdown", async () => {
  const color = RGBA.fromInts(200, 200, 200)
  const makeCtx = (opts: {
    input: number
    cacheRead: number
    cacheWrite?: number
    cost: number
    subagentCost: number
    supportsCache?: boolean
  }) =>
    ({
      theme: { text: { base: color, muted: color } },
      data: {
        session: {
          get: () => ({ location: { directory: "/workspace" }, cost: opts.cost }),
          cost: () => opts.cost + opts.subagentCost,
          message: {
            list: () => [
              {
                id: "m1",
                type: "assistant",
                model: { providerID: "opencode", id: "deepseek-v4.1-flash" },
                tokens: {
                  input: opts.input,
                  output: 50,
                  reasoning: 0,
                  cache: { read: opts.cacheRead, write: opts.cacheWrite ?? 0 },
                },
              },
            ],
          },
        },
        location: {
          model: {
            list: () =>
              opts.supportsCache
                ? [{ providerID: "opencode", id: "deepseek-v4.1-flash", limit: { context: 128_000 }, cost: [{ input: 0.12, output: 0.48, cache: { read: 0.0024, write: 0 } }] }]
                : [],
          },
        },
      },
    }) as unknown as Context

  // Non-caching provider (no cache pricing and zero cache tokens) must not show a false "cold start" label.
  const noCache = await testRender(
    () => <SidebarContext context={makeCtx({ input: 5000, cacheRead: 0, cost: 0.1, subagentCost: 0 })} sessionID="s0" />,
    { width: 42, height: 10 },
  )
  try {
    await noCache.renderOnce()
    expect(noCache.captureCharFrame()).not.toContain("cold start")
    expect(noCache.captureCharFrame()).not.toContain("cached")
  } finally {
    noCache.renderer.destroy()
  }

  // Caching model on cold start (or with cacheWrite > 0) shows "cold start · 0% cached".
  const cold = await testRender(
    () => (
      <SidebarContext
        context={makeCtx({ input: 5000, cacheRead: 0, cost: 0.1, subagentCost: 0, supportsCache: true })}
        sessionID="s1"
      />
    ),
    { width: 42, height: 10 },
  )
  try {
    await cold.renderOnce()
    expect(cold.captureCharFrame()).toContain("cold start · 0% cached")
    expect(cold.captureCharFrame()).not.toContain("subagents")
  } finally {
    cold.renderer.destroy()
  }

  const warm = await testRender(
    () => (
      <SidebarContext
        context={makeCtx({ input: 100, cacheRead: 99_900, cost: 0.12, subagentCost: 0.45 })}
        sessionID="s2"
      />
    ),
    { width: 42, height: 10 },
  )
  try {
    await warm.renderOnce()
    const frame = warm.captureCharFrame()
    expect(frame).toContain("99.9% cached")
    expect(frame).toContain("$0.57 spent")
    expect(frame).toContain("$0.45 subagents")
  } finally {
    warm.renderer.destroy()
  }
})

test("sidebar shows previous cache hit labeled (prev) while running without cache counters", async () => {
  const color = RGBA.fromInts(200, 200, 200)
  const ctx = {
    theme: { text: { base: color, muted: color } },
    data: {
      session: {
        get: () => ({ location: { directory: "/workspace" }, cost: 0 }),
        cost: () => 0,
        message: {
          list: () => [
            {
              id: "m1",
              type: "assistant",
              model: { providerID: "antigravity-acp", id: "gemini-helium" },
              time: { created: 1, completed: 2 },
              tokens: { input: 6_000, output: 50, reasoning: 0, cache: { read: 94_000, write: 0 } },
            },
            {
              id: "m2",
              type: "assistant",
              model: { providerID: "antigravity-acp", id: "gemini-helium" },
              time: { created: 3 },
              tokens: { input: 120_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            },
          ],
        },
      },
      location: {
        model: { list: () => [] },
      },
    },
  } as unknown as Context

  const app = await testRender(() => <SidebarContext context={ctx} sessionID="s3" />, {
    width: 42,
    height: 10,
  })
  try {
    await app.renderOnce()
    const frame = app.captureCharFrame()
    expect(frame).toContain("120,000 tokens")
    expect(frame).toContain("94% cached (prev)")
    expect(frame).not.toContain("cold start")
  } finally {
    app.renderer.destroy()
  }
})

test("sidebar reactively updates cache state label from providerUi without a new message", async () => {
  const color = RGBA.fromInts(200, 200, 200)
  const [cacheState, setCacheState] = createSignal<ExperimentalProviderSessionCacheState>({ state: "warm" })
  const unregister = providerUiRegistry.register("test-cache-plugin", {
    providerID: "test-provider",
    sessionCacheState: (sessionID) => (sessionID === "s-live" ? cacheState() : undefined),
  })
  const ctx = {
    theme: { text: { base: color, muted: color } },
    data: {
      session: {
        get: () => ({ location: { directory: "/workspace" }, cost: 0 }),
        cost: () => 0,
        message: {
          list: () => [
            {
              id: "m1",
              type: "assistant",
              model: { providerID: "test-provider", id: "test-model" },
              time: { created: 1, completed: 2 },
              tokens: { input: 10_000, output: 50, reasoning: 0, cache: { read: 90_000, write: 0 } },
            },
          ],
        },
      },
      location: {
        model: { list: () => [] },
      },
    },
  } as unknown as Context

  const app = await testRender(() => <SidebarContext context={ctx} sessionID="s-live" />, {
    width: 48,
    height: 10,
  })
  try {
    await app.renderOnce()
    expect(app.captureCharFrame()).toContain("90% cached")
    expect(app.captureCharFrame()).not.toContain("cold")

    setCacheState({ state: "cold", reason: "ttl" })
    await app.renderOnce()
    expect(app.captureCharFrame()).toContain("90% cached (cold · ttl)")

    setCacheState({ state: "cold", reason: "account" })
    await app.renderOnce()
    expect(app.captureCharFrame()).toContain("90% cached (cold · account)")

    setCacheState({ state: "warm" })
    await app.renderOnce()
    expect(app.captureCharFrame()).not.toContain("cold")
  } finally {
    unregister()
    app.renderer.destroy()
  }
})
