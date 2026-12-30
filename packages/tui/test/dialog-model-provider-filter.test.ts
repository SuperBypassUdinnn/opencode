import { afterEach, describe, expect, test } from "bun:test"
import { createComponent } from "solid-js"
import { DialogModel } from "../src/component/dialog-model"
import { createPluginContext, type Registry, type usePluginHost } from "../src/plugin/api"
import { providerUiRegistry } from "../src/plugin/provider-ui"
import { model, renderLocal } from "./fixture/local"
import { directory, json } from "./fixture/tui-client"

function pluginModel(local: ReturnType<typeof usePluginHost>["local"]) {
  const host = {
    app: {},
    client: {},
    keymap: {},
    shortcuts: {},
    keymapState: {},
    sessionTabs: {},
    local,
  } as unknown as ReturnType<typeof usePluginHost>
  const registry: Registry = { has: () => false, set() {}, remove() {}, active: () => true }
  return createPluginContext({ host, id: "test", options: undefined, owned: [], registry }).ui.model
}

afterEach(() => {
  providerUiRegistry.release("test-filter")
})

describe("ui.model.set", () => {
  test("validates availability, sets model and valid variant, and records recent", async () => {
    await using setup = await renderLocal({
      models: [model("first", ["low", "high"]), model("second", ["medium", "high"])],
    })
    const api = pluginModel(setup.local)

    expect(
      api.set?.({ providerID: "provider", modelID: "second", variant: "high" }, { recent: true }),
    ).toBe(true)
    expect(api.current()).toEqual({ providerID: "provider", modelID: "second", variant: "high" })
    expect(setup.local.model.recent()[0]).toEqual({ providerID: "provider", modelID: "second" })
  })

  test("ignores unknown variants after switching to a valid model", async () => {
    await using setup = await renderLocal({
      models: [model("first", ["low"]), model("second", ["medium"])],
    })
    const api = pluginModel(setup.local)

    expect(
      api.set?.({ providerID: "provider", modelID: "second", variant: "nonexistent" }),
    ).toBe(true)
    expect(api.current()).toEqual({ providerID: "provider", modelID: "second", variant: undefined })
  })

  test("returns false for unavailable models without calling host.local.model.set", async () => {
    await using setup = await renderLocal({
      models: [model("first", ["low", "high"])],
    })
    let setCalls = 0
    const originalSet = setup.local.model.set
    const wrappedLocal = {
      ...setup.local,
      model: {
        ...setup.local.model,
        set(target: { providerID: string; modelID: string }, options?: { recent?: boolean }) {
          setCalls += 1
          return originalSet(target, options)
        },
      },
    }
    const api = pluginModel(wrappedLocal)

    expect(api.set?.({ providerID: "provider", modelID: "missing", variant: "high" }, { recent: true })).toBe(false)
    expect(setCalls).toBe(0)
    expect(api.current()).toEqual({ providerID: "provider", modelID: "first", variant: undefined })
  })
})

describe("DialogModel providerUi filterModel", () => {
  test("hides disallowed models from Favorites, Recent, and provider list per active session", async () => {
    const seenSessionIDs: Array<string | undefined> = []
    providerUiRegistry.register("test-filter", {
      providerID: "custom",
      filterModel: ({ modelID, sessionID }) => {
        seenSessionIDs.push(sessionID)
        if (sessionID === "ses_limited") return modelID === "basic"
        return true
      },
    })

    await using setup = await renderLocal({
      models: [
        { ...model("basic"), providerID: "custom", name: "Basic Model" },
        { ...model("premium"), providerID: "custom", name: "Premium Model" },
        { ...model("recent-premium"), providerID: "custom", name: "Recent Premium Model" },
        { ...model("other"), providerID: "other", name: "Other Provider Model" },
      ],
      preferences: {
        favorite: [{ providerID: "custom", modelID: "premium" }],
        recent: [{ providerID: "custom", modelID: "recent-premium" }],
      },
      fetch: (url) => {
        if (url.pathname === "/api/integration")
          return json({
            location: { directory },
            data: [
              {
                id: "custom",
                name: "Custom",
                methods: [{ type: "key" }],
                connections: [{ type: "credential", id: "cred_1", label: "Key", active: true }],
              },
              {
                id: "other",
                name: "Other",
                methods: [{ type: "key" }],
                connections: [{ type: "credential", id: "cred_2", label: "Key", active: true }],
              },
            ],
          })
        if (url.pathname === "/api/provider")
          return json({
            location: { directory },
            data: [
              { id: "custom", name: "Custom", activation: "enabled", package: "custom" },
              { id: "other", name: "Other", activation: "enabled", package: "other" },
            ],
          })
      },
    })

    setup.renderer.resize(100, 50)
    setup.route.navigate({ type: "session", sessionID: "ses_limited" })
    setup.dialog.replace(() => createComponent(DialogModel, {}))
    await setup.renderOnce()
    const limitedFrame = setup.captureCharFrame()
    expect(limitedFrame).toContain("Basic Model")
    expect(limitedFrame).toContain("Other Provider Model")
    expect(limitedFrame).not.toContain("Premium Model")
    expect(limitedFrame).not.toContain("Recent Premium Model")
    expect(seenSessionIDs).toContain("ses_limited")

    setup.route.navigate({ type: "session", sessionID: "ses_full" })
    await setup.renderOnce()
    const fullFrame = setup.captureCharFrame()
    expect(fullFrame).toContain("Basic Model")
    expect(fullFrame).toContain("Premium Model")
    expect(fullFrame).toContain("Recent Premium Model")
    expect(fullFrame).toContain("Other Provider Model")

    seenSessionIDs.length = 0
    setup.route.navigate({ type: "home" })
    await setup.renderOnce()
    expect(seenSessionIDs).toContain(undefined)
  })
})
