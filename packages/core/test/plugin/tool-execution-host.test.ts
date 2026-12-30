import { describe, expect } from "bun:test"
import { ai, ToolFailure } from "@opencode/ai/effect"
import { ChatCompletions } from "@opencode/ai/apis"
import { TestLLM } from "../../../ai/test/lib/testing"
import { Agent } from "@opencode/core/agent"
import { Bus } from "@opencode/core/bus"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Permission } from "@opencode/core/permission"
import { Plugin } from "@opencode/core/plugin"
import { PluginHost } from "@opencode/core/plugin/host"
import { PluginHooks } from "@opencode/core/plugin/hooks"
import { PluginPromise } from "@opencode/core/plugin/promise"
import { Session } from "@opencode/core/session"
import { SessionMessage } from "@opencode/core/session/message"
import type { SessionModelRequest } from "@opencode/core/session/model-request"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import { SessionStep } from "@opencode/core/session/runner/step"
import { SessionToolExecution } from "@opencode/core/session/tool-execution"
import { Snapshot } from "@opencode/core/snapshot"
import { Tool } from "@opencode/core/tool"
import { ToolOutput } from "@opencode/core/tool-output"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { isRecord } from "@opencode/util/record"
import { Effect, Fiber, Layer, Schema } from "effect"
import { languageModel } from "../../../ai/test/lib/model"
import { testEffect } from "../lib/effect"
import { makePluginTestLayer } from "./fixture"

const permission = Layer.succeed(
  Permission.Service,
  Permission.Service.of({
    close: Effect.void,
    ask: (input) => Effect.succeed({ id: input.id ?? Permission.ID.create(), effect: "ask" }),
    assert: (input) =>
      input.action === "gated"
        ? Effect.fail(new Permission.BlockedError({ rules: [], permission: input.action, resources: input.resources }))
        : Effect.void,
    assertNotDenied: () => Effect.void,
    allows: () => Effect.succeed(false),
    reply: () => Effect.void,
    get: () => Effect.succeed(undefined),
    forSession: () => Effect.succeed([]),
    list: () => Effect.succeed([]),
    nested: () => Effect.void,
  }),
)

const layer = Layer.mergeAll(
  makePluginTestLayer(permission),
  AppNodeBuilder.build(LayerNode.group([ToolOutput.node])),
  TestLLM.layer(),
)

const it = testEffect(layer)

const model = SessionRunnerModel.resolved(
  languageModel({
    id: "test-model",
    provider: "test",
    api: ChatCompletions.with({ baseURL: "https://example.test/v1" }),
  }),
  {
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    limit: { context: 100_000, output: 1_000 },
    cost: [],
  },
)

const captureToolEvents = (sessionID: Session.ID) =>
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const items: Array<{ readonly type: string; readonly data: Record<string, unknown> }> = []
    const unsubscribe = yield* bus.listen((event) =>
      Effect.sync(() => {
        if (!event.type.startsWith("session.tool.")) return
        if (!isRecord(event.data)) return
        if (event.data.sessionID !== sessionID) return
        items.push({ type: event.type, data: event.data })
      }),
    )
    return { items, unsubscribe }
  })

const beginStep = Effect.fn(function* (input: {
  readonly sessionID: Session.ID
  readonly assistantMessageID: SessionMessage.ID
  readonly executeTool: SessionModelRequest.Prepared["executeTool"]
}) {
  const llm = yield* TestLLM.Test
  const gate = yield* llm.gate()
  yield* llm.push(TestLLM.stop())
  const steps = yield* SessionStep.make.pipe(
    Effect.provide(
      Layer.mock(Snapshot.Service)({
        capture: () => Effect.succeed(undefined),
        files: () => Effect.succeed([]),
      }),
    ),
  )
  const fiber = yield* steps
    .attempt({
      isLocationClosed: () => false,
      sessionID: input.sessionID,
      assistantMessageID: input.assistantMessageID,
      agent: Agent.defaultID,
      model,
      prepared: {
        retry: () => Effect.void,
        request: ai.request({ model: model.model, prompt: "Run a bridged tool" }),
        options: {},
        executeTool: input.executeTool,
      },
      retry: () => Effect.succeed({ retry: false }),
      recoverContinuation: true,
      recoverOverflow: Effect.succeed(false),
      recoverSignature: Effect.succeed(false),
    })
    .pipe(Effect.forkChild)
  yield* gate.started
  return { fiber, release: gate.release }
})

describe("PluginHost session.tool", () => {
  it.live("exposes definitions() with compiled JSON schemas and metadata", () =>
    Effect.gen(function* () {
      const plugins = yield* Plugin.Service
      const context = yield* PluginHost.make(plugins, "tool-definitions-host-test")
      const tools = yield* Tool.Service
      const jsonSchema = {
        type: "object",
        properties: { path: { type: "string" } },
        required: ["path"],
        additionalProperties: false,
      } as const
      yield* tools.transform((editor) => {
        editor.add({
          name: "echo",
          description: "Echo text",
          input: Schema.Struct({ text: Schema.String }),
          options: { codemode: false },
          execute: () => Effect.succeed({ content: "ok" }),
        })
        editor.add({
          name: "json_tool",
          description: "JSON tool",
          input: jsonSchema,
          options: { codemode: false },
          execute: () => Effect.succeed({ content: "ok" }),
        })
        editor.add({
          name: "status",
          description: "Namespaced status",
          input: Schema.Struct({}),
          options: { namespace: "bridge", codemode: false },
          execute: () => Effect.succeed({ content: "ok" }),
        })
      })

      let observed: ReadonlyArray<{
        readonly id: string
        readonly name: string
        readonly namespace?: string
        readonly description: string
        readonly inputSchema: Readonly<Record<string, unknown>>
      }> = []

      yield* PluginPromise.fromPromise({
        id: "test.session-tool-definitions",
        async setup(ctx) {
          observed = await ctx.session.tool.definitions()
        },
      }).effect(context)

      const byId = new Map(observed.map((item) => [item.id, item]))
      expect(byId.get("echo")).toMatchObject({
        id: "echo",
        name: "echo",
        description: "Echo text",
        inputSchema: {
          type: "object",
          properties: { text: { type: "string" } },
          required: ["text"],
        },
      })
      expect(byId.get("echo")).not.toHaveProperty("namespace")
      expect(byId.get("json_tool")).toEqual({
        id: "json_tool",
        name: "json_tool",
        description: "JSON tool",
        inputSchema: jsonSchema,
      })
      expect(byId.get("bridge_status")).toMatchObject({
        id: "bridge_status",
        name: "status",
        namespace: "bridge",
        description: "Namespaced status",
      })
    }),
  )

  it.live("executes tools on the active step with hooks, displayOnly parts, and structured errors", () =>
    Effect.gen(function* () {
      const plugins = yield* Plugin.Service
      const context = yield* PluginHost.make(plugins, "tool-execution-host-test")
      const created = yield* context.session.create({ title: "tool execution host test" })
      const sessionID = Session.ID.make(created.id)
      const assistantMessageID = SessionMessage.ID.create()
      const tools = yield* Tool.Service
      const hooks = yield* PluginHooks.Service
      const permissions = yield* Permission.Service
      const hookOrder: string[] = []

      yield* hooks.register("tool", "execute.before", (event) =>
        Effect.sync(() => {
          hookOrder.push(`before:${event.tool}`)
        }),
      )
      yield* hooks.register("tool", "execute.after", (event) =>
        Effect.sync(() => {
          hookOrder.push(`after:${event.tool}:${event.status}`)
        }),
      )
      yield* tools.transform((editor) => {
        editor.add({
          name: "echo",
          description: "Echo text",
          input: Schema.Struct({ text: Schema.String }),
          output: Schema.Struct({ echoed: Schema.String }),
          options: { codemode: false },
          execute: (input) =>
            Effect.sync(() => {
              hookOrder.push("execute:echo")
              return { output: { echoed: input.text }, content: input.text, metadata: { from: "echo" } }
            }),
        })
        editor.add({
          name: "failing",
          description: "Always fails",
          input: Schema.Struct({}),
          options: { codemode: false },
          execute: () => Effect.fail(new Tool.Error({ message: "boom", metadata: { stage: "fail" } })),
        })
        editor.add({
          name: "gated",
          description: "Blocked by permission",
          input: Schema.Struct({}),
          options: { codemode: false },
          execute: (_input, toolContext) =>
            permissions
              .assert({ action: "gated", resources: ["*"], ...Permission.invocation(toolContext) })
              .pipe(
                Effect.as({ content: "allowed" }),
                Effect.mapError((error) => new ToolFailure({ message: "Permission denied: gated", error })),
              ),
        })
      })

      const snapshot = yield* tools.snapshot()
      const events = yield* captureToolEvents(sessionID)
      const step = yield* beginStep({
        sessionID,
        assistantMessageID,
        executeTool: (input) => snapshot.execute(input),
      })

      let ok: unknown
      let failed: unknown
      let denied: unknown
      yield* PluginPromise.fromPromise({
        id: "test.session-tool-execute",
        async setup(ctx) {
          ok = await ctx.session.tool.execute({
            sessionID,
            tool: "echo",
            input: { text: "hello" },
            callID: "call_host_echo",
          })
          failed = await ctx.session.tool.execute({
            sessionID,
            tool: "failing",
            input: {},
            callID: "call_host_fail",
          })
          denied = await ctx.session.tool.execute({
            sessionID,
            tool: "gated",
            input: {},
            callID: "call_host_gated",
          })
        },
      }).effect(context)

      yield* step.release
      const outcome = yield* Fiber.join(step.fiber)
      yield* events.unsubscribe

      expect(outcome).toEqual(SessionStep.Outcome.Completed({ needsContinuation: false }))
      expect(ok).toEqual({
        status: "completed",
        callID: "call_host_echo",
        content: [{ type: "text", text: "hello" }],
        output: { echoed: "hello" },
        metadata: { from: "echo", truncated: false },
      })
      expect(failed).toEqual({
        status: "error",
        callID: "call_host_fail",
        error: { message: "boom", type: "tool.execution" },
        metadata: { stage: "fail" },
      })
      expect(denied).toEqual({
        status: "error",
        callID: "call_host_gated",
        error: { message: "Permission denied: gated", type: "permission.rejected" },
      })
      expect(hookOrder).toEqual([
        "before:echo",
        "execute:echo",
        "after:echo:completed",
        "before:failing",
        "after:failing:error",
        "before:gated",
        "after:gated:error",
      ])
      expect(events.items.map((event) => event.type)).toEqual([
        "session.tool.input.started",
        "session.tool.called",
        "session.tool.success",
        "session.tool.input.started",
        "session.tool.called",
        "session.tool.failed",
        "session.tool.input.started",
        "session.tool.called",
        "session.tool.failed",
      ])
      expect(events.items[0]?.data).toMatchObject({ id: "call_host_echo", name: "echo", displayOnly: true })
      expect(events.items[2]?.data).toMatchObject({ id: "call_host_echo", executed: false })
      expect(events.items[5]?.data).toMatchObject({
        id: "call_host_fail",
        executed: false,
        error: { type: "tool.execution", message: "boom" },
      })
      expect(events.items[8]?.data).toMatchObject({
        id: "call_host_gated",
        executed: false,
        error: { type: "permission.rejected", message: "Permission denied: gated" },
      })
    }),
  )

  it.live("rejects with NoActiveStep when idle and Session.NotFoundError for unknown sessions", () =>
    Effect.gen(function* () {
      const plugins = yield* Plugin.Service
      const context = yield* PluginHost.make(plugins, "tool-execution-errors-host-test")
      const created = yield* context.session.create({ title: "idle tool host test" })
      const missing = Session.ID.create()

      yield* PluginPromise.fromPromise({
        id: "test.session-tool-errors",
        async setup(ctx) {
          await expect(
            ctx.session.tool.execute({ sessionID: created.id, tool: "echo", input: {} }),
          ).rejects.toMatchObject({ _tag: "SessionToolExecution.NoActiveStep" })
          await expect(
            ctx.session.tool.execute({ sessionID: missing, tool: "echo", input: {} }),
          ).rejects.toMatchObject({ _tag: "Session.NotFoundError", sessionID: missing })
        },
      }).effect(context)

      // Also confirm Effect surface preserves typed errors.
      const idle = yield* context.session.tool
        .execute({ sessionID: created.id, tool: "echo", input: {} })
        .pipe(Effect.flip)
      expect(idle).toBeInstanceOf(SessionToolExecution.NoActiveStep)
      const unknown = yield* context.session.tool
        .execute({ sessionID: missing, tool: "echo", input: {} })
        .pipe(Effect.flip)
      expect(unknown).toBeInstanceOf(Session.NotFoundError)
    }),
  )
})
