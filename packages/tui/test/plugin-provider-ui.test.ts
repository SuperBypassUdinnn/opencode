import { describe, expect, test } from "bun:test"
import { createEffect, createRoot } from "solid-js"
import {
  createProviderUiRegistry,
  isProviderModelAllowed,
  mergeProviderAuthOptions,
  providerModelAction,
  providerUiRegistry,
} from "../src/plugin/provider-ui"

describe("providerUi registry", () => {
  test("exports a shared singleton registry", () => {
    expect(typeof providerUiRegistry.register).toBe("function")
    expect(typeof providerUiRegistry.release).toBe("function")
    expect(typeof providerUiRegistry.authEntries).toBe("function")
    expect(typeof providerUiRegistry.modelActionFor).toBe("function")
    expect(typeof providerUiRegistry.modelFiltersFor).toBe("function")
    expect(typeof providerUiRegistry.runOnSessionCreated).toBe("function")
  })

  test("registers auth, modelPickerAction, and onSessionCreated entries", async () => {
    const registry = createProviderUiRegistry()
    const calls: string[] = []
    const authStatus = () => ({ connected: true, summary: "work · signed in" })
    const authRun = () => {
      calls.push("auth")
    }
    const modelRun = () => {
      calls.push("model")
    }

    registry.register("plugin-a", {
      providerID: "provider-a",
      auth: {
        id: "provider-a-auth",
        name: "Provider A",
        category: "Providers",
        searchText: "provider a login",
        status: authStatus,
        run: authRun,
      },
      modelPickerAction: {
        title: "switch profile",
        bind: "ctrl+p",
        run: modelRun,
      },
      onSessionCreated: async (input) => {
        calls.push(`session:${input.sessionID}:${input.model.providerID}/${input.model.modelID}`)
      },
    })
    registry.register("plugin-b", {
      providerID: "provider-b",
    })

    expect(registry.authEntries()).toEqual([
      {
        id: "provider-a-auth",
        name: "Provider A",
        category: "Providers",
        searchText: "provider a login",
        status: authStatus,
        run: authRun,
      },
    ])
    expect(registry.modelActionFor("provider-a")?.title).toBe("switch profile")
    expect(registry.modelActionFor("provider-b")).toBeUndefined()

    await registry.runOnSessionCreated({
      sessionID: "ses_1",
      model: { providerID: "provider-a", modelID: "model-1" },
    })

    expect(calls).toEqual(["session:ses_1:provider-a/model-1"])
  })

  test("disposer removes only its own entry and is idempotent", () => {
    const registry = createProviderUiRegistry()
    const disposeFirst = registry.register("owner-a", {
      providerID: "provider-a",
      auth: {
        id: "first",
        name: "First",
        status: () => ({ connected: true }),
        run: () => {},
      },
    })
    registry.register("owner-a", {
      providerID: "provider-a",
      auth: {
        id: "second",
        name: "Second",
        status: () => ({ connected: false }),
        run: () => {},
      },
    })

    disposeFirst()
    disposeFirst()

    expect(registry.authEntries().map((entry) => entry.id)).toEqual(["second"])
  })

  test("release removes only the specified owner entries", () => {
    const registry = createProviderUiRegistry()
    registry.register("owner-a", {
      providerID: "provider-a",
      auth: {
        id: "a-1",
        name: "A1",
        status: () => ({ connected: true }),
        run: () => {},
      },
      modelPickerAction: {
        title: "action-a",
        run: () => {},
      },
    })
    registry.register("owner-a", {
      providerID: "provider-a",
      auth: {
        id: "a-2",
        name: "A2",
        status: () => ({ connected: false }),
        run: () => {},
      },
    })
    registry.register("owner-b", {
      providerID: "provider-b",
      auth: {
        id: "b-1",
        name: "B1",
        status: () => ({ connected: true }),
        run: () => {},
      },
      modelPickerAction: {
        title: "action-b",
        run: () => {},
      },
    })

    registry.release("missing-owner")
    expect(registry.authEntries().map((entry) => entry.id)).toEqual(["a-1", "a-2", "b-1"])

    registry.release("owner-a")
    expect(registry.authEntries().map((entry) => entry.id)).toEqual(["b-1"])
    expect(registry.modelActionFor("provider-a")).toBeUndefined()
    expect(registry.modelActionFor("provider-b")?.title).toBe("action-b")
  })

  test("modelActionFor returns the latest registered action and falls back when disposed", () => {
    const registry = createProviderUiRegistry()
    registry.register("owner-1", {
      providerID: "provider-x",
      modelPickerAction: {
        title: "first action",
        run: () => {},
      },
    })
    const disposeLatest = registry.register("owner-2", {
      providerID: "provider-x",
      modelPickerAction: {
        title: "latest action",
        run: () => {},
      },
    })
    registry.register("owner-3", {
      providerID: "provider-y",
      modelPickerAction: {
        title: "other provider action",
        run: () => {},
      },
    })

    expect(registry.modelActionFor("provider-x")?.title).toBe("latest action")

    disposeLatest()
    expect(registry.modelActionFor("provider-x")?.title).toBe("first action")
  })

  test("runOnSessionCreated awaits callbacks sequentially and propagates errors", async () => {
    const registry = createProviderUiRegistry()
    const order: string[] = []
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })

    registry.register("owner-1", {
      providerID: "provider-a",
      onSessionCreated: async () => {
        order.push("first:start")
        await firstGate
        order.push("first:end")
      },
    })
    registry.register("owner-2", {
      providerID: "provider-a",
      onSessionCreated: async () => {
        order.push("second:start")
        order.push("second:end")
      },
    })

    const pending = registry.runOnSessionCreated({
      sessionID: "ses_seq",
      model: { providerID: "provider-a", modelID: "m" },
    })

    await Promise.resolve()
    expect(order).toEqual(["first:start"])
    releaseFirst()
    await pending
    expect(order).toEqual(["first:start", "first:end", "second:start", "second:end"])

    const errRegistry = createProviderUiRegistry()
    const errOrder: string[] = []
    errRegistry.register("owner-1", {
      providerID: "provider-a",
      onSessionCreated: async () => {
        errOrder.push("before-throw")
        throw new Error("profile benched")
      },
    })
    errRegistry.register("owner-2", {
      providerID: "provider-a",
      onSessionCreated: async () => {
        errOrder.push("after-throw")
      },
    })

    await expect(
      errRegistry.runOnSessionCreated({
        sessionID: "ses_err",
        model: { providerID: "provider-a", modelID: "m" },
      }),
    ).rejects.toThrow("profile benched")
    expect(errOrder).toEqual(["before-throw"])
  })

  test("notifies reactive observers on register, dispose, and release", () => {
    const registry = createProviderUiRegistry()
    const seenAuth: string[][] = []
    const seenAction: Array<string | undefined> = []

    const disposeRoot = createRoot((dispose) => {
      createEffect(() => {
        seenAuth.push(registry.authEntries().map((entry) => entry.id))
      })
      createEffect(() => {
        seenAction.push(registry.modelActionFor("provider-r")?.title)
      })
      return dispose
    })

    const disposeOne = registry.register("owner-1", {
      providerID: "provider-r",
      auth: {
        id: "r-1",
        name: "R1",
        status: () => ({ connected: true }),
        run: () => {},
      },
      modelPickerAction: {
        title: "switch-r",
        run: () => {},
      },
    })
    disposeOne()
    disposeOne()

    registry.register("owner-2", {
      providerID: "provider-r",
      auth: {
        id: "r-2",
        name: "R2",
        status: () => ({ connected: false }),
        run: () => {},
      },
    })
    registry.release("owner-2")
    disposeRoot()

    expect(seenAuth).toEqual([[], ["r-1"], [], ["r-2"], []])
    expect(seenAction).toStrictEqual([undefined, "switch-r", undefined, undefined, undefined])
  })

  test("mergeProviderAuthOptions skips duplicate IDs, applies semantic status colors, and runs entry callback", () => {
    const calls: string[] = []
    const colors = { success: "green", warning: "yellow", error: "red" } as const
    const standard = [
      {
        title: "OpenAI",
        value: "openai",
        category: "Popular",
      },
    ]

    const merged = mergeProviderAuthOptions(
      standard,
      [
        {
          id: "openai",
          name: "Duplicate OpenAI",
          status: () => ({ connected: true, summary: "should be skipped" }),
          run: () => {
            calls.push("dup")
          },
        },
        {
          id: "custom-ok",
          name: "Custom OK",
          searchText: "custom provider ok",
          status: () => ({ connected: true, summary: "work · signed in" }),
          run: () => {
            calls.push("ok")
          },
        },
        {
          id: "custom-warn",
          name: "Custom Warn",
          category: "Providers",
          status: () => ({ connected: true, summary: "work · expiring", attention: "warning" }),
          run: () => {
            calls.push("warn")
          },
        },
        {
          id: "custom-err",
          name: "Custom Err",
          status: () => ({ connected: false, summary: "work · benched", attention: "error" }),
          run: () => {
            calls.push("err")
          },
        },
      ],
      colors,
    )

    expect(merged.map((item) => item.value)).toEqual(["openai", "custom-ok", "custom-warn", "custom-err"])
    expect(merged[0]).toEqual(standard[0])

    const ok = merged[1]
    const warn = merged[2]
    const err = merged[3]
    expect(ok).toMatchObject({
      title: "Custom OK",
      value: "custom-ok",
      searchText: "custom provider ok",
      category: "Services",
      footer: "work · signed in",
      footerColor: undefined,
      gutterColor: "green",
    })
    expect(warn).toMatchObject({
      title: "Custom Warn",
      value: "custom-warn",
      searchText: "custom-warn",
      category: "Providers",
      footer: "work · expiring",
      footerColor: "yellow",
      gutterColor: undefined,
    })
    expect(err).toMatchObject({
      title: "Custom Err",
      value: "custom-err",
      searchText: "custom-err",
      category: "Services",
      footer: "work · benched",
      footerColor: "red",
      gutterColor: undefined,
    })

    if (ok && "onSelect" in ok) ok.onSelect()
    if (warn && "onSelect" in warn) warn.onSelect()
    if (err && "onSelect" in err) err.onSelect()
    expect(calls).toEqual(["ok", "warn", "err"])
  })

  test("providerModelAction defaults bind to ctrl+g and invokes registered action", async () => {
    const registry = createProviderUiRegistry()
    const received: Array<{ providerID: string; modelID: string }> = []

    registry.register("owner-default", {
      providerID: "provider-default-bind",
      modelPickerAction: {
        title: "switch profile",
        run: async (input) => {
          received.push(input)
        },
      },
    })
    registry.register("owner-custom", {
      providerID: "provider-custom-bind",
      modelPickerAction: {
        title: "manage account",
        bind: "ctrl+r",
        run: (input) => {
          received.push(input)
        },
      },
    })

    expect(providerModelAction(registry, undefined)).toBeUndefined()
    expect(providerModelAction(registry, "unregistered")).toBeUndefined()

    const defaultAction = providerModelAction(registry, "provider-default-bind")
    expect(defaultAction?.command).toBe("model.dialog.provider_action")
    expect(defaultAction?.title).toBe("switch profile")
    expect(defaultAction?.bind).toBe("ctrl+g")
    await defaultAction?.run({ providerID: "provider-default-bind", modelID: "m1" })

    const customAction = providerModelAction(registry, "provider-custom-bind")
    expect(customAction?.bind).toBe("ctrl+r")
    expect(customAction?.title).toBe("manage account")
    await customAction?.run({ providerID: "provider-custom-bind", modelID: "m2" })

    expect(received).toEqual([
      { providerID: "provider-default-bind", modelID: "m1" },
      { providerID: "provider-custom-bind", modelID: "m2" },
    ])
  })

  test("newSession.gate waits for runOnSessionCreated before Turn-1 send and recovers on rejection", async () => {
    const registry = createProviderUiRegistry()
    const events: string[] = []
    let releaseHook!: () => void
    const hookGate = new Promise<void>((resolve) => {
      releaseHook = resolve
    })

    registry.register("owner-gate", {
      providerID: "provider-g",
      onSessionCreated: async (input) => {
        events.push(`hook:start:${input.sessionID}`)
        await hookGate
        events.push(`hook:end:${input.sessionID}`)
      },
    })

    const gate = Promise.resolve({ id: "ses_gate" }).then(async (info) => {
      events.push("env")
      await registry.runOnSessionCreated({
        sessionID: info.id,
        model: { providerID: "provider-g", modelID: "model-g" },
      })
    })
    const recovered: unknown[] = []
    const dispatch = gate
      .then(() => {
        events.push("send")
      })
      .catch((error) => {
        recovered.push(error)
      })

    await Promise.resolve()
    await Promise.resolve()
    expect(events).toEqual(["env", "hook:start:ses_gate"])
    releaseHook()
    await dispatch
    expect(events).toEqual(["env", "hook:start:ses_gate", "hook:end:ses_gate", "send"])
    expect(recovered).toEqual([])

    const failingRegistry = createProviderUiRegistry()
    failingRegistry.register("owner-fail", {
      providerID: "provider-g",
      onSessionCreated: async () => {
        throw new Error("profile benched")
      },
    })
    const failEvents: string[] = []
    const failRecovered: unknown[] = []
    await Promise.resolve({ id: "ses_fail" })
      .then(async (info) => {
        await failingRegistry.runOnSessionCreated({
          sessionID: info.id,
          model: { providerID: "provider-g", modelID: "model-g" },
        })
      })
      .then(() => {
        failEvents.push("send")
      })
      .catch((error) => {
        failRecovered.push(error)
      })

    expect(failEvents).toEqual([])
    expect(failRecovered).toHaveLength(1)
    expect(failRecovered[0]).toBeInstanceOf(Error)
    expect((failRecovered[0] as Error).message).toBe("profile benched")
  })

  test("isProviderModelAllowed returns true when no filterModel is registered for the provider", () => {
    const registry = createProviderUiRegistry()
    expect(
      isProviderModelAllowed(registry, {
        providerID: "provider-a",
        modelID: "model-1",
        sessionID: "ses_1",
      }),
    ).toBe(true)

    registry.register("owner-other", {
      providerID: "provider-b",
      filterModel: () => false,
    })

    expect(
      isProviderModelAllowed(registry, {
        providerID: "provider-a",
        modelID: "model-1",
        sessionID: "ses_1",
      }),
    ).toBe(true)
    expect(
      isProviderModelAllowed(registry, {
        providerID: "provider-b",
        modelID: "model-1",
        sessionID: "ses_1",
      }),
    ).toBe(false)
  })

  test("isProviderModelAllowed evaluates all matching filters with sessionID and handles disposal", () => {
    const registry = createProviderUiRegistry()
    const seen: Array<{ providerID: string; modelID: string; sessionID?: string }> = []

    const disposeFirst = registry.register("owner-1", {
      providerID: "provider-a",
      filterModel: (input) => {
        seen.push(input)
        return input.modelID !== "blocked-by-first"
      },
    })
    registry.register("owner-2", {
      providerID: "provider-a",
      filterModel: (input) => input.sessionID !== "ses_free" || input.modelID === "basic",
    })

    expect(
      isProviderModelAllowed(registry, {
        providerID: "provider-a",
        modelID: "basic",
        sessionID: "ses_free",
      }),
    ).toBe(true)
    expect(
      isProviderModelAllowed(registry, {
        providerID: "provider-a",
        modelID: "pro-model",
        sessionID: "ses_free",
      }),
    ).toBe(false)
    expect(
      isProviderModelAllowed(registry, {
        providerID: "provider-a",
        modelID: "pro-model",
        sessionID: "ses_pro",
      }),
    ).toBe(true)
    expect(
      isProviderModelAllowed(registry, {
        providerID: "provider-a",
        modelID: "blocked-by-first",
        sessionID: "ses_pro",
      }),
    ).toBe(false)
    expect(seen).toContainEqual({
      providerID: "provider-a",
      modelID: "basic",
      sessionID: "ses_free",
    })

    disposeFirst()
    expect(
      isProviderModelAllowed(registry, {
        providerID: "provider-a",
        modelID: "blocked-by-first",
        sessionID: "ses_pro",
      }),
    ).toBe(true)
  })

  test("isProviderModelAllowed fails open on thrown error and still checks sibling filters", () => {
    const registry = createProviderUiRegistry()
    registry.register("owner-throw", {
      providerID: "provider-a",
      filterModel: () => {
        throw new Error("filter crashed")
      },
    })

    expect(
      isProviderModelAllowed(registry, {
        providerID: "provider-a",
        modelID: "model-1",
      }),
    ).toBe(true)

    registry.register("owner-deny", {
      providerID: "provider-a",
      filterModel: (input) => input.modelID !== "denied",
    })

    expect(
      isProviderModelAllowed(registry, {
        providerID: "provider-a",
        modelID: "model-1",
      }),
    ).toBe(true)
    expect(
      isProviderModelAllowed(registry, {
        providerID: "provider-a",
        modelID: "denied",
      }),
    ).toBe(false)
  })

  test("modelFiltersFor notifies reactive observers on register, dispose, and release", () => {
    const registry = createProviderUiRegistry()
    const counts: number[] = []
    const disposeRoot = createRoot((dispose) => {
      createEffect(() => {
        counts.push(registry.modelFiltersFor("provider-f").length)
      })
      return dispose
    })

    const disposeOne = registry.register("owner-1", {
      providerID: "provider-f",
      filterModel: () => true,
    })
    registry.register("owner-2", {
      providerID: "provider-f",
      filterModel: () => false,
    })
    disposeOne()
    registry.release("owner-2")
    disposeRoot()

    expect(counts).toEqual([0, 1, 2, 1, 0])
  })
})
