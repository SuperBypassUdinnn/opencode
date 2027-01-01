import { expect } from "bun:test"
import { Mcp } from "@opencode/core/mcp/index"
import { NotFoundError } from "@opencode/core/session/error"
import { emptyMcp } from "../fixture/mcp"
import { Permission } from "@opencode/core/permission"
import { Plugin } from "@opencode/core/plugin"
import { PluginHost } from "@opencode/core/plugin/host"
import { PluginPromise } from "@opencode/core/plugin/promise"
import { Tool } from "@opencode/core/tool"
import { Mcp as SchemaMcp } from "@opencode/schema/mcp"
import type { MCPDomain } from "@opencode/plugin/promise/mcp"
import { Effect, Exit, Layer, Option } from "effect"
import { testEffect } from "../lib/effect"
import { makePluginTestLayer } from "./fixture"

const catalog = SchemaMcp.ResourceCatalog.make({
  resources: [{ server: "srv", name: "res", uri: "mcp://srv/res", description: "a resource" }],
  templates: [],
})

const prompts: SchemaMcp.Prompt[] = [
  SchemaMcp.Prompt.make({ server: "srv-a", name: "prompt-a", title: "Prompt A" }),
  SchemaMcp.Prompt.make({ server: "srv-b", name: "prompt-b", title: "Prompt B" }),
]

const content = SchemaMcp.ResourceContent.make({
  server: "srv",
  uri: "mcp://srv/res",
  contents: [{ type: "text", uri: "mcp://srv/res", text: "hello" }],
})

let asserted: Permission.AssertInput[] = []
let failMode: "blocked" | "corrected" | undefined = undefined
let resourceCatalogCalls = 0
let resourcesServers: string[] = []
let readResourceResult: SchemaMcp.ResourceContent | undefined = content
let readResourceCalls: ReadonlyArray<{ readonly server: string; readonly uri: string }> = []
let promptCalls: ReadonlyArray<{ readonly server: string; readonly name: string; readonly args?: Readonly<Record<string, string>> }> = []

const reset = () => {
  asserted = []
  failMode = undefined
  resourceCatalogCalls = 0
  resourcesServers = []
  readResourceCalls = []
  promptCalls = []
  readResourceResult = content
}

const permissionLayer = Layer.succeed(
  Permission.Service,
  Permission.Service.of({
    close: Effect.void,
    ask: () => Effect.succeed({ id: Permission.ID.create(), effect: "ask" }),
    assert: (input) => {
      asserted.push(input)
      if (failMode === "blocked")
        return Effect.fail(
          new Permission.BlockedError({ rules: [], permission: "opencode_read_mcp_resource", resources: ["*"] }),
        )
      if (failMode === "corrected") return Effect.fail(new Permission.CorrectedError({ feedback: "use another server" }))
      return Effect.void
    },
    assertNotDenied: () => Effect.void,
    allows: () => Effect.succeed(false),
    reply: () => Effect.void,
    get: () => Effect.succeed(undefined),
    forSession: () => Effect.succeed([]),
    list: () => Effect.succeed([]),
    nested: () => Effect.void,
  }),
)

const mcpReplacement = Mcp.node.replace(
  Layer.succeed(
    Mcp.Service,
    Mcp.Service.of({
      ...emptyMcp,
      resourceCatalog: () => {
        resourceCatalogCalls++
        return Effect.succeed(catalog)
      },
      resources: (input) => {
        resourcesServers.push(input.server)
        return Effect.succeed(catalog)
      },
      readResource: (input) => {
        readResourceCalls = [...readResourceCalls, { server: input.server, uri: input.uri }]
        return Effect.succeed(readResourceResult)
      },
      prompts: () => Effect.succeed(prompts),
      prompt: (input) => {
        promptCalls = [...promptCalls, { server: input.server, name: input.name, args: input.args }]
        return Effect.succeed(undefined)
      },
    }),
  ),
)

const it = testEffect(makePluginTestLayer(permissionLayer, undefined, [mcpReplacement]))

it.live("metadata listing requires a valid session and does not assert permission", () =>
  Effect.gen(function* () {
    reset()
    const host = yield* PluginHost.make(yield* Plugin.Service, "test")
    const session = yield* host.session.create({ title: "session" })

    const listed = yield* host.mcp.resources({ sessionID: session.id })
    expect(listed.data).toBe(catalog)
    expect(asserted).toEqual([])

    const promptsList = yield* host.mcp.prompts({ sessionID: session.id })
    expect(promptsList.data.map((prompt) => prompt.name)).toEqual(["prompt-a", "prompt-b"])
    expect(asserted).toEqual([])

    const unknown = yield* host.mcp.resources({ sessionID: "ses_unknown" }).pipe(Effect.exit)
    expect(Exit.isFailure(unknown)).toBe(true)
    expect(Option.getOrUndefined(Exit.findErrorOption(unknown))).toBeInstanceOf(NotFoundError)
    expect(asserted).toEqual([])
  }),
)

it.live("resources uses resourceCatalog without a server and resources with a server", () =>
  Effect.gen(function* () {
    reset()
    const host = yield* PluginHost.make(yield* Plugin.Service, "test")
    const session = yield* host.session.create({ title: "session" })

    const noServer = yield* host.mcp.resources({ sessionID: session.id })
    expect(noServer.data).toBe(catalog)
    expect(resourceCatalogCalls).toBe(1)
    expect(resourcesServers).toEqual([])

    const withServer = yield* host.mcp.resources({ sessionID: session.id, server: "srv" })
    expect(withServer.data).toBe(catalog)
    expect(resourceCatalogCalls).toBe(1)
    expect(resourcesServers).toEqual(["srv"])
  }),
)

it.live("prompts returns all prompts and filters by server", () =>
  Effect.gen(function* () {
    reset()
    const host = yield* PluginHost.make(yield* Plugin.Service, "test")
    const session = yield* host.session.create({ title: "session" })

    const all = yield* host.mcp.prompts({ sessionID: session.id })
    expect(all.data.map((prompt) => prompt.name)).toEqual(["prompt-a", "prompt-b"])

    const filtered = yield* host.mcp.prompts({ sessionID: session.id, server: "srv-a" })
    expect(filtered.data.map((prompt) => prompt.name)).toEqual(["prompt-a"])
  }),
)

it.live("readResource asserts exactly and forwards to Mcp.Service", () =>
  Effect.gen(function* () {
    reset()
    const host = yield* PluginHost.make(yield* Plugin.Service, "test")
    const session = yield* host.session.create({ title: "session" })

    const result = yield* host.mcp.readResource({ sessionID: session.id, server: "srv", uri: "mcp://srv/res" })
    expect(result.data).toBe(content)
    expect(readResourceCalls).toEqual([{ server: "srv", uri: "mcp://srv/res" }])
    expect(asserted).toEqual([
      {
        sessionID: session.id,
        action: "opencode_read_mcp_resource",
        resources: ["srv:mcp://srv/res"],
        save: ["srv:*"],
        metadata: { server: "srv", uri: "mcp://srv/res" },
      },
    ])
  }),
)

it.live("readResource returns undefined for a disconnected or unsupported server", () =>
  Effect.gen(function* () {
    reset()
    readResourceResult = undefined
    const host = yield* PluginHost.make(yield* Plugin.Service, "test")
    const session = yield* host.session.create({ title: "session" })

    const result = yield* host.mcp.readResource({ sessionID: session.id, server: "srv", uri: "mcp://srv/res" })
    expect(result.data).toBeUndefined()
  }),
)

it.live("readResource maps permission failures to Tool.Error", () =>
  Effect.gen(function* () {
    reset()
    const host = yield* PluginHost.make(yield* Plugin.Service, "test")
    const session = yield* host.session.create({ title: "session" })

    failMode = "blocked"
    const blocked = Option.getOrUndefined(
      Exit.findErrorOption(yield* host.mcp.readResource({ sessionID: session.id, server: "srv", uri: "mcp://srv/res" }).pipe(Effect.exit)),
    ) as Tool.Error
    expect(blocked).toBeInstanceOf(Tool.Error)
    expect(blocked.message).toBe("Permission denied: opencode_read_mcp_resource")
    expect(blocked.error).toBeInstanceOf(Permission.BlockedError)

    failMode = "corrected"
    const corrected = Option.getOrUndefined(
      Exit.findErrorOption(yield* host.mcp.readResource({ sessionID: session.id, server: "srv", uri: "mcp://srv/res" }).pipe(Effect.exit)),
    ) as Tool.Error
    expect(corrected).toBeInstanceOf(Tool.Error)
    expect(corrected.message).toBe("use another server")
    expect(corrected.error).toBeInstanceOf(Permission.CorrectedError)
  }),
)

it.live("prompt asserts exactly, forwards args, and maps permission failures", () =>
  Effect.gen(function* () {
    reset()
    const host = yield* PluginHost.make(yield* Plugin.Service, "test")
    const session = yield* host.session.create({ title: "session" })

    const result = yield* host.mcp.prompt({
      sessionID: session.id,
      server: "srv",
      name: "prompt-a",
      args: { key: "value" },
    })
    expect(result.data).toBeUndefined()
    expect(promptCalls).toEqual([{ server: "srv", name: "prompt-a", args: { key: "value" } }])
    expect(asserted).toEqual([
      {
        sessionID: session.id,
        action: "opencode_get_mcp_prompt",
        resources: ["srv:prompt-a"],
        save: ["srv:*"],
        metadata: { server: "srv", name: "prompt-a" },
      },
    ])
  }),
)

it.live("promise adapter exposes the four mcp methods", () =>
  Effect.gen(function* () {
    reset()
    let mcpDomain: MCPDomain | undefined
    const host = yield* PluginHost.make(yield* Plugin.Service, "test")
    const session = yield* host.session.create({ title: "session" })

    yield* PluginPromise.fromPromise({
      id: "promise-mcp",
      async setup(context) {
        mcpDomain = context.mcp
      },
    }).effect(host)

    expect(mcpDomain).toBeDefined()
    const listed = yield* Effect.promise(() => mcpDomain!.resources({ sessionID: session.id }))
    expect(listed.data).toBe(catalog)

    const read = yield* Effect.promise(() => mcpDomain!.readResource({ sessionID: session.id, server: "srv", uri: "mcp://srv/res" }))
    expect(read.data).toBe(content)

    const all = yield* Effect.promise(() => mcpDomain!.prompts({ sessionID: session.id }))
    expect(all.data.map((prompt) => prompt.name)).toEqual(["prompt-a", "prompt-b"])

    const got = yield* Effect.promise(() => mcpDomain!.prompt({ sessionID: session.id, server: "srv", name: "prompt-a" }))
    expect(got.data).toBeUndefined()
  }),
)

it.live("promise adapter propagates permission rejection", () =>
  Effect.gen(function* () {
    reset()
    failMode = "blocked"
    let mcpDomain: MCPDomain | undefined
    const host = yield* PluginHost.make(yield* Plugin.Service, "test")
    const session = yield* host.session.create({ title: "session" })

    yield* PluginPromise.fromPromise({
      id: "promise-mcp",
      async setup(context) {
        mcpDomain = context.mcp
      },
    }).effect(host)

    const error = yield* Effect.promise(() =>
      mcpDomain!.readResource({ sessionID: session.id, server: "srv", uri: "mcp://srv/res" }).then(() => undefined, (e: unknown) => e),
    )
    expect(error).toMatchObject({ _tag: "Tool.Error", message: "Permission denied: opencode_read_mcp_resource" })
  }),
)
