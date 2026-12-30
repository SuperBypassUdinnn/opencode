import { describe, expect, test } from "bun:test"
import { createEffect, createRoot } from "solid-js"
import { createProviderUiRegistry, providerUiRegistry } from "../src/plugin/provider-ui"

describe("providerUi registry", () => {
  test("exports a shared singleton registry", () => {
    expect(typeof providerUiRegistry.register).toBe("function")
    expect(typeof providerUiRegistry.release).toBe("function")
    expect(typeof providerUiRegistry.authEntries).toBe("function")
    expect(typeof providerUiRegistry.modelActionFor).toBe("function")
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
})
