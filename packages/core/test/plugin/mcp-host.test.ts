import { expect } from "bun:test"
import { Location } from "@opencode/core/location"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { Mcp } from "@opencode/core/mcp/index"
import { NotFoundError } from "@opencode/core/session/error"
import { Permission } from "@opencode/core/permission"
import { Plugin } from "@opencode/core/plugin"
import { PluginHost } from "@opencode/core/plugin/host"
import { PluginPromise } from "@opencode/core/plugin/promise"
import { AbsolutePath } from "@opencode/core/schema"
import { Tool } from "@opencode/core/tool"
import { Mcp as SchemaMcp } from "@opencode/schema/mcp"
import type { MCPDomain } from "@opencode/plugin/promise/mcp"
import { Context, Effect, Exit, Layer, Option } from "effect"
import { emptyMcp } from "../fixture/mcp"
import { tmpdirScoped } from "../fixture/tmpdir"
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

type AssertCall = {
  readonly input: Permission.AssertInput
  readonly options: Permission.AssertOptions | undefined
}

type PermissionState = {
  calls: AssertCall[]
  failMode: "blocked" | "corrected" | undefined
}

type McpState = {
  resourceCatalogCalls: number
  resourceCatalogResult: SchemaMcp.ResourceCatalog
  resourcesServers: string[]
  resourcesResult: SchemaMcp.ResourceCatalog
  readResourceCalls: Array<{ readonly server: string; readonly uri: string }>
  readResourceResult: SchemaMcp.ResourceContent | undefined
  promptsResult: SchemaMcp.Prompt[]
  promptCalls: Array<{
    readonly server: string
    readonly name: string
    readonly args?: Record<string, string>
  }>
  promptResult: SchemaMcp.PromptResult | undefined
}

const permissionStates = new WeakMap<Permission.Interface, PermissionState>()
const mcpStates = new WeakMap<Mcp.Interface, McpState>()

const permissionState = (service: Permission.Interface) => {
  const state = permissionStates.get(service)
  if (!state) throw new Error("missing permission state")
  return state
}

const mcpState = (service: Mcp.Interface) => {
  const state = mcpStates.get(service)
  if (!state) throw new Error("missing mcp state")
  return state
}

const permissionLayer = Layer.effect(
  Permission.Service,
  Effect.sync(() => {
    const state: PermissionState = { calls: [], failMode: undefined }
    const service = Permission.Service.of({
      close: Effect.void,
      ask: () => Effect.succeed({ id: Permission.ID.create(), effect: "ask" }),
      assert: (input, options) => {
        state.calls.push({ input, options })
        if (state.failMode === "blocked")
          return Effect.fail(
            new Permission.BlockedError({ rules: [], permission: input.action, resources: ["*"] }),
          )
        if (state.failMode === "corrected")
          return Effect.fail(new Permission.CorrectedError({ feedback: "use another server" }))
        return Effect.void
      },
      assertNotDenied: () => Effect.void,
      allows: () => Effect.succeed(false),
      reply: () => Effect.void,
      get: () => Effect.succeed(undefined),
      forSession: () => Effect.succeed([]),
      list: () => Effect.succeed([]),
      nested: () => Effect.void,
    })
    permissionStates.set(service, state)
    return service
  }),
)

const mcpReplacement = Mcp.node.replace(
  Layer.effect(
    Mcp.Service,
    Effect.sync(() => {
      const state: McpState = {
        resourceCatalogCalls: 0,
        resourceCatalogResult: catalog,
        resourcesServers: [],
        resourcesResult: catalog,
        readResourceCalls: [],
        readResourceResult: content,
        promptsResult: prompts,
        promptCalls: [],
        promptResult: undefined,
      }
      const service = Mcp.Service.of({
        ...emptyMcp,
        resourceCatalog: () => {
          state.resourceCatalogCalls++
          return Effect.succeed(state.resourceCatalogResult)
        },
        resources: (input) => {
          state.resourcesServers.push(input.server)
          return Effect.succeed(state.resourcesResult)
        },
        readResource: (input) => {
          state.readResourceCalls.push({ server: input.server, uri: input.uri })
          return Effect.succeed(state.readResourceResult)
        },
        prompts: () => Effect.succeed(state.promptsResult),
        prompt: (input) => {
          state.promptCalls.push({ server: input.server, name: input.name, args: input.args })
          return Effect.succeed(state.promptResult)
        },
      })
      mcpStates.set(service, state)
      return service
    }),
  ),
)

const it = testEffect(makePluginTestLayer(permissionLayer, undefined, [mcpReplacement]))

it.live("metadata listing requires a valid session and does not assert permission", () =>
  Effect.gen(function* () {
    const permission = permissionState(yield* Permission.Service)
    const host = yield* PluginHost.make(yield* Plugin.Service, "test")
    const session = yield* host.session.create({ title: "session" })

    const listed = yield* host.mcp.resources({ sessionID: session.id })
    expect(listed.data).toBe(catalog)
    expect(permission.calls).toEqual([])

    const promptsList = yield* host.mcp.prompts({ sessionID: session.id })
    expect(promptsList.data.map((prompt) => prompt.name)).toEqual(["prompt-a", "prompt-b"])
    expect(permission.calls).toEqual([])

    const unknown = yield* host.mcp.resources({ sessionID: "ses_unknown" }).pipe(Effect.exit)
    expect(Exit.isFailure(unknown)).toBe(true)
    expect(Option.getOrUndefined(Exit.findErrorOption(unknown))).toBeInstanceOf(NotFoundError)
    expect(permission.calls).toEqual([])
  }),
)

it.live("resources uses resourceCatalog without a server and resources with a server", () =>
  Effect.gen(function* () {
    const mcp = mcpState(yield* Mcp.Service)
    const host = yield* PluginHost.make(yield* Plugin.Service, "test")
    const session = yield* host.session.create({ title: "session" })

    const noServer = yield* host.mcp.resources({ sessionID: session.id })
    expect(noServer.data).toBe(catalog)
    expect(mcp.resourceCatalogCalls).toBe(1)
    expect(mcp.resourcesServers).toEqual([])

    const withServer = yield* host.mcp.resources({ sessionID: session.id, server: "srv" })
    expect(withServer.data).toBe(catalog)
    expect(mcp.resourceCatalogCalls).toBe(1)
    expect(mcp.resourcesServers).toEqual(["srv"])
  }),
)

it.live("prompts returns all prompts and filters by server", () =>
  Effect.gen(function* () {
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
    const permission = permissionState(yield* Permission.Service)
    const mcp = mcpState(yield* Mcp.Service)
    const host = yield* PluginHost.make(yield* Plugin.Service, "test")
    const session = yield* host.session.create({ title: "session" })

    const result = yield* host.mcp.readResource({ sessionID: session.id, server: "srv", uri: "mcp://srv/res" })
    expect(result.data).toBe(content)
    expect(mcp.readResourceCalls).toEqual([{ server: "srv", uri: "mcp://srv/res" }])
    expect(permission.calls).toEqual([
      {
        input: {
          sessionID: session.id,
          action: "opencode_read_mcp_resource",
          resources: ["srv:mcp://srv/res"],
          save: ["srv:*"],
          metadata: { server: "srv", uri: "mcp://srv/res" },
        },
        options: { directory: result.location.directory },
      },
    ])
    expect(permission.calls[0]?.options?.directory).toBe(session.location.directory)
  }),
)

it.live("readResource returns undefined for a disconnected or unsupported server", () =>
  Effect.gen(function* () {
    const mcp = mcpState(yield* Mcp.Service)
    mcp.readResourceResult = undefined
    const host = yield* PluginHost.make(yield* Plugin.Service, "test")
    const session = yield* host.session.create({ title: "session" })

    const result = yield* host.mcp.readResource({ sessionID: session.id, server: "srv", uri: "mcp://srv/res" })
    expect(result.data).toBeUndefined()
  }),
)

it.live("readResource maps permission failures to Tool.Error", () =>
  Effect.gen(function* () {
    const permission = permissionState(yield* Permission.Service)
    const host = yield* PluginHost.make(yield* Plugin.Service, "test")
    const session = yield* host.session.create({ title: "session" })

    permission.failMode = "blocked"
    const blocked = Option.getOrUndefined(
      Exit.findErrorOption(yield* host.mcp.readResource({ sessionID: session.id, server: "srv", uri: "mcp://srv/res" }).pipe(Effect.exit)),
    ) as Tool.Error
    expect(blocked).toBeInstanceOf(Tool.Error)
    expect(blocked.message).toBe("Permission denied: opencode_read_mcp_resource")
    expect(blocked.error).toBeInstanceOf(Permission.BlockedError)

    permission.failMode = "corrected"
    const corrected = Option.getOrUndefined(
      Exit.findErrorOption(yield* host.mcp.readResource({ sessionID: session.id, server: "srv", uri: "mcp://srv/res" }).pipe(Effect.exit)),
    ) as Tool.Error
    expect(corrected).toBeInstanceOf(Tool.Error)
    expect(corrected.message).toBe("use another server")
    expect(corrected.error).toBeInstanceOf(Permission.CorrectedError)
  }),
)

it.live("readResource maps Session.NotFoundError to Tool.Error", () =>
  Effect.gen(function* () {
    const host = yield* PluginHost.make(yield* Plugin.Service, "test")

    const error = Option.getOrUndefined(
      Exit.findErrorOption(
        yield* host.mcp.readResource({ sessionID: "ses_unknown", server: "srv", uri: "mcp://srv/res" }).pipe(Effect.exit),
      ),
    ) as Tool.Error
    expect(error).toBeInstanceOf(Tool.Error)
    expect(error.message).toBe("Session not found: ses_unknown")
    expect(error.error).toBeInstanceOf(NotFoundError)
    expect(String((error.error as NotFoundError).sessionID)).toBe("ses_unknown")
  }),
)

it.live("prompt asserts exactly and forwards args", () =>
  Effect.gen(function* () {
    const permission = permissionState(yield* Permission.Service)
    const mcp = mcpState(yield* Mcp.Service)
    const host = yield* PluginHost.make(yield* Plugin.Service, "test")
    const session = yield* host.session.create({ title: "session" })

    const result = yield* host.mcp.prompt({
      sessionID: session.id,
      server: "srv",
      name: "prompt-a",
      args: { key: "value" },
    })
    expect(result.data).toBeUndefined()
    expect(mcp.promptCalls).toEqual([{ server: "srv", name: "prompt-a", args: { key: "value" } }])
    expect(permission.calls).toEqual([
      {
        input: {
          sessionID: session.id,
          action: "opencode_get_mcp_prompt",
          resources: ["srv:prompt-a"],
          save: ["srv:*"],
          metadata: { server: "srv", name: "prompt-a" },
        },
        options: { directory: result.location.directory },
      },
    ])
    expect(permission.calls[0]?.options?.directory).toBe(session.location.directory)
  }),
)

it.live("prompt maps permission failures to Tool.Error", () =>
  Effect.gen(function* () {
    const permission = permissionState(yield* Permission.Service)
    const host = yield* PluginHost.make(yield* Plugin.Service, "test")
    const session = yield* host.session.create({ title: "session" })

    permission.failMode = "blocked"
    const blocked = Option.getOrUndefined(
      Exit.findErrorOption(
        yield* host.mcp.prompt({ sessionID: session.id, server: "srv", name: "prompt-a" }).pipe(Effect.exit),
      ),
    ) as Tool.Error
    expect(blocked).toBeInstanceOf(Tool.Error)
    expect(blocked.message).toBe("Permission denied: opencode_get_mcp_prompt")
    expect(blocked.error).toBeInstanceOf(Permission.BlockedError)

    permission.failMode = "corrected"
    const corrected = Option.getOrUndefined(
      Exit.findErrorOption(
        yield* host.mcp.prompt({ sessionID: session.id, server: "srv", name: "prompt-a" }).pipe(Effect.exit),
      ),
    ) as Tool.Error
    expect(corrected).toBeInstanceOf(Tool.Error)
    expect(corrected.message).toBe("use another server")
    expect(corrected.error).toBeInstanceOf(Permission.CorrectedError)
  }),
)

it.live("promise adapter exposes the four mcp methods", () =>
  Effect.gen(function* () {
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
    const permission = permissionState(yield* Permission.Service)
    permission.failMode = "blocked"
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

it.live("mcp operations resolve the session Location services and permission directory", () =>
  Effect.gen(function* () {
    const plugins = yield* Plugin.Service
    const locations = yield* LocationServiceMap.Service
    const ownPermission = yield* Permission.Service
    const ownMcp = yield* Mcp.Service
    const ref = Location.Ref.make({ directory: AbsolutePath.make((yield* tmpdirScoped()).path) })

    const target = yield* locations.contextEffect(ref)
    const targetPermission = Context.get(target, Permission.Service)
    const targetMcp = Context.get(target, Mcp.Service)
    expect(targetPermission).not.toBe(ownPermission)
    expect(targetMcp).not.toBe(ownMcp)

    const ownPermissionState = permissionState(ownPermission)
    const targetPermissionState = permissionState(targetPermission)
    const ownMcpState = mcpState(ownMcp)
    const targetMcpState = mcpState(targetMcp)

    const host = yield* PluginHost.make(plugins, "test")
    const session = yield* host.session.create({ title: "Other location", location: ref })
    expect(session.location.directory).toBe(ref.directory)

    // Tag target Location outputs so host responses prove which Mcp.Service answered.
    const targetCatalog = SchemaMcp.ResourceCatalog.make({
      resources: [{ server: "target", name: "res", uri: "mcp://target/res" }],
      templates: [],
    })
    const targetPrompts = [SchemaMcp.Prompt.make({ server: "target", name: "target-prompt" })]
    const targetContent = SchemaMcp.ResourceContent.make({
      server: "target",
      uri: "mcp://target/res",
      contents: [{ type: "text", uri: "mcp://target/res", text: "target" }],
    })
    const targetPromptResult = SchemaMcp.PromptResult.make({
      messages: [{ role: "user", content: { type: "text", text: "target" } }],
    })
    targetMcpState.resourceCatalogResult = targetCatalog
    targetMcpState.resourcesResult = targetCatalog
    targetMcpState.readResourceResult = targetContent
    targetMcpState.promptsResult = targetPrompts
    targetMcpState.promptResult = targetPromptResult

    // Metadata listings resolve the target Location's Mcp.Service and never assert permission.
    const listed = yield* host.mcp.resources({ sessionID: session.id })
    expect(listed.location.directory).toBe(ref.directory)
    expect(listed.data).toBe(targetCatalog)
    expect(targetMcpState.resourceCatalogCalls).toBe(1)
    expect(ownMcpState.resourceCatalogCalls).toBe(0)

    const byServer = yield* host.mcp.resources({ sessionID: session.id, server: "target" })
    expect(byServer.location.directory).toBe(ref.directory)
    expect(byServer.data).toBe(targetCatalog)
    expect(targetMcpState.resourcesServers).toEqual(["target"])

    const promptsList = yield* host.mcp.prompts({ sessionID: session.id })
    expect(promptsList.location.directory).toBe(ref.directory)
    expect(promptsList.data).toEqual(targetPrompts)
    expect(targetPermissionState.calls).toEqual([])
    expect(ownPermissionState.calls).toEqual([])

    // readResource asserts through the target Location's Permission.Service with the session Location directory.
    const read = yield* host.mcp.readResource({ sessionID: session.id, server: "target", uri: "mcp://target/res" })
    expect(read.location.directory).toBe(ref.directory)
    expect(read.data).toBe(targetContent)
    expect(targetMcpState.readResourceCalls).toEqual([{ server: "target", uri: "mcp://target/res" }])
    expect(ownMcpState.readResourceCalls).toEqual([])
    expect(targetPermissionState.calls).toEqual([
      {
        input: {
          sessionID: session.id,
          action: "opencode_read_mcp_resource",
          resources: ["target:mcp://target/res"],
          save: ["target:*"],
          metadata: { server: "target", uri: "mcp://target/res" },
        },
        options: { directory: ref.directory },
      },
    ])
    expect(ownPermissionState.calls).toEqual([])

    // prompt asserts through the target Location's Permission.Service with the session Location directory.
    const prompt = yield* host.mcp.prompt({
      sessionID: session.id,
      server: "target",
      name: "target-prompt",
      args: { key: "value" },
    })
    expect(prompt.location.directory).toBe(ref.directory)
    expect(prompt.data).toBe(targetPromptResult)
    expect(targetMcpState.promptCalls).toEqual([{ server: "target", name: "target-prompt", args: { key: "value" } }])
    expect(ownMcpState.promptCalls).toEqual([])
    expect(targetPermissionState.calls).toHaveLength(2)
    expect(targetPermissionState.calls[1]).toEqual({
      input: {
        sessionID: session.id,
        action: "opencode_get_mcp_prompt",
        resources: ["target:target-prompt"],
        save: ["target:*"],
        metadata: { server: "target", name: "target-prompt" },
      },
      options: { directory: ref.directory },
    })
    expect(ownPermissionState.calls).toEqual([])
  }),
)
