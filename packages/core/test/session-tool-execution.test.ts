import { describe, expect } from "bun:test"
import { ai, ToolFailure } from "@opencode/ai/effect"
import { ChatCompletions } from "@opencode/ai/apis"
import { TestLLM } from "../../ai/test/lib/testing"
import { Agent } from "@opencode/core/agent"
import { Bus } from "@opencode/core/bus"
import { CodeModeSnapshotFile } from "@opencode/core/codemode/snapshot-file"
import { Database } from "@opencode/core/database/database"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Flag } from "@opencode/core/flag"
import { Permission } from "@opencode/core/permission"
import { PluginHooks } from "@opencode/core/plugin/hooks"
import { Project } from "@opencode/core/project"
import { ProjectTable } from "@opencode/core/project/sql"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { SessionMessage } from "@opencode/core/session/message"
import type { SessionModelRequest } from "@opencode/core/session/model-request"
import { SessionProjector } from "@opencode/core/session/projector"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import { SessionStep } from "@opencode/core/session/runner/step"
import { SessionTable } from "@opencode/core/session/sql"
import { SessionToolExecution } from "@opencode/core/session/tool-execution"
import { SessionToolParts } from "@opencode/core/session/tool-parts"
import { Snapshot } from "@opencode/core/snapshot"
import { Tool } from "@opencode/core/tool"
import { ToolOutput } from "@opencode/core/tool-output"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { isRecord } from "@opencode/util/record"
import { Deferred, Effect, Fiber, Layer, Schema } from "effect"
import { languageModel } from "../../ai/test/lib/model"
import { testEffect } from "./lib/effect"
import { permissionLayer } from "./lib/permission"
import { toolNodeReplacements } from "./lib/tool"

const permission = permissionLayer({
  assert: (input) =>
    input.action === "gated"
      ? Effect.fail(
          new Permission.BlockedError({ rules: [], permission: input.action, resources: input.resources }),
        )
      : Effect.void,
})

const layer = Layer.merge(
  AppNodeBuilder.build(
    LayerNode.group([
      Database.node,
      Bus.node,
      SessionProjector.node,
      ToolOutput.node,
      SessionToolParts.node,
      SessionToolExecution.node,
      Permission.node,
      Tool.node,
      PluginHooks.node,
      CodeModeSnapshotFile.node,
    ]),
    [Bus.node.replace(Bus.configured({ persist: true })), ...toolNodeReplacements(permission)],
  ).pipe(Layer.provide(Layer.succeed(Flag.Overrides, undefined))),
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

const prepareSession = (sessionID: Session.ID) =>
  Effect.gen(function* () {
    const db = (yield* Database.Service).db
    yield* db
      .insert(ProjectTable)
      .values({ id: Project.ID.global, worktree: AbsolutePath.make("/project"), sandboxes: [] })
      .onConflictDoNothing()
      .run()
    yield* db
      .insert(SessionTable)
      .values({
        id: sessionID,
        project_id: Project.ID.global,
        slug: "tool-execution",
        directory: "/project",
        version: "test",
      })
      .run()
  }).pipe(Effect.orDie)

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
  readonly lastStep?: boolean
  readonly endsTurnTool?: string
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
      ...(input.lastStep === undefined ? {} : { lastStep: input.lastStep }),
      ...(input.endsTurnTool === undefined ? {} : { endsTurnTool: input.endsTurnTool }),
      retry: () => Effect.succeed({ retry: false }),
      recoverContinuation: true,
      recoverOverflow: Effect.succeed(false),
      recoverSignature: Effect.succeed(false),
    })
    .pipe(Effect.forkChild)
  yield* gate.started
  return { fiber, release: gate.release }
})

describe("Session tool execution service", () => {
  it.effect("fails with NoActiveStep when no step is registered", () =>
    Effect.gen(function* () {
      const service = yield* SessionToolExecution.Service
      const sessionID = Session.ID.create()
      const idle = yield* service
        .active(sessionID)
        .pipe(Effect.catchTag("SessionToolExecution.NoActiveStep", () => Effect.succeed(true)))
      expect(idle).toBe(true)
    }),
  )

  it.effect("register then active returns the same registration and releases with its scope", () =>
    Effect.gen(function* () {
      const service = yield* SessionToolExecution.Service
      const sessionID = Session.ID.create()
      const assistantMessageID = SessionMessage.ID.create()
      const entry: SessionToolExecution.Registration = {
        assistantMessageID,
        execute: () => Effect.succeed({ status: "error", callID: "call_idle", error: { message: "idle" } }),
      }
      yield* Effect.gen(function* () {
        yield* service.register(sessionID, entry)
        expect(yield* service.active(sessionID)).toBe(entry)
      }).pipe(Effect.scoped)
      const released = yield* service
        .active(sessionID)
        .pipe(Effect.catchTag("SessionToolExecution.NoActiveStep", () => Effect.succeed(true)))
      expect(released).toBe(true)
    }),
  )
})

describe("Session tool execution during an active step", () => {
  it.effect("runs hooks, real context, progress, and canonical display-only events for a direct tool", () =>
    Effect.gen(function* () {
      const sessionID = Session.ID.create()
      const assistantMessageID = SessionMessage.ID.create()
      yield* prepareSession(sessionID)
      const tools = yield* Tool.Service
      const hooks = yield* PluginHooks.Service
      const order: string[] = []
      let observed:
        | {
            readonly sessionID: string
            readonly agent: string
            readonly messageID: string
            readonly id: string
            readonly hasProgress: boolean
            readonly hasCancel: boolean
          }
        | undefined
      yield* hooks.register("tool", "execute.before", (event) =>
        Effect.sync(() => {
          order.push("before")
          expect(event.tool).toBe("echo")
          expect(event.id).toBe(Tool.CallID.make("call_echo"))
          expect(event.sessionID).toBe(sessionID)
          expect(event.agent).toBe(Agent.defaultID)
          expect(event.messageID).toBe(assistantMessageID)
        }),
      )
      yield* hooks.register("tool", "execute.after", (event) =>
        Effect.sync(() => {
          order.push("after")
          expect(event.tool).toBe("echo")
          expect(event.status).toBe("completed")
        }),
      )
      yield* tools.transform((editor) =>
        editor.add({
          name: "echo",
          description: "Echo text",
          input: Schema.Struct({ text: Schema.String }),
          output: Schema.Struct({ echoed: Schema.String }),
          options: { codemode: false },
          execute: (input, context) =>
            Effect.gen(function* () {
              order.push("execute")
              observed = {
                sessionID: context.sessionID,
                agent: context.agent,
                messageID: context.messageID,
                id: context.id,
                hasProgress: typeof context.progress === "function",
                hasCancel: context.cancel !== undefined,
              }
              yield* context.progress({ phase: "working" })
              order.push("progress")
              return { output: { echoed: input.text }, content: input.text, metadata: { from: "echo" } }
            }),
        }),
      )
      const snapshot = yield* tools.snapshot()
      const events = yield* captureToolEvents(sessionID)
      const step = yield* beginStep({
        sessionID,
        assistantMessageID,
        executeTool: (input) => snapshot.execute(input),
      })
      const service = yield* SessionToolExecution.Service
      const registration = yield* service.active(sessionID)
      const result = yield* registration.execute({ tool: "echo", input: { text: "hello" }, callID: "call_echo" })
      yield* step.release
      const outcome = yield* Fiber.join(step.fiber)
      yield* events.unsubscribe

      expect(result).toEqual({
        status: "completed",
        callID: "call_echo",
        content: [{ type: "text", text: "hello" }],
        output: { echoed: "hello" },
        metadata: { from: "echo", truncated: false },
      })
      expect(observed).toEqual({
        sessionID,
        agent: Agent.defaultID,
        messageID: assistantMessageID,
        id: "call_echo",
        hasProgress: true,
        hasCancel: true,
      })
      expect(order).toEqual(["before", "execute", "progress", "after"])
      expect(outcome).toEqual(SessionStep.Outcome.Completed({ needsContinuation: false }))
      expect(events.items.map((event) => event.type)).toEqual([
        "session.tool.input.started",
        "session.tool.called",
        "session.tool.progress",
        "session.tool.success",
      ])
      expect(events.items[0]?.data).toMatchObject({ id: "call_echo", name: "echo", displayOnly: true })
      expect(events.items[1]?.data).toMatchObject({
        id: "call_echo",
        input: { text: "hello" },
        executed: false,
      })
      expect(events.items[2]?.data).toMatchObject({ id: "call_echo", metadata: { phase: "working" } })
      expect(events.items[3]?.data).toMatchObject({
        id: "call_echo",
        executed: false,
        content: [{ type: "text", text: "hello" }],
        metadata: { from: "echo", truncated: false },
      })

      const released = yield* service
        .active(sessionID)
        .pipe(Effect.catchTag("SessionToolExecution.NoActiveStep", () => Effect.succeed(true)))
      expect(released).toBe(true)
    }),
  )

  it.effect("executes a namespaced Code Mode tool through its effective id", () =>
    Effect.gen(function* () {
      const sessionID = Session.ID.create()
      const assistantMessageID = SessionMessage.ID.create()
      yield* prepareSession(sessionID)
      const tools = yield* Tool.Service
      let codemode: boolean | undefined
      yield* tools.transform((editor) =>
        editor.add({
          name: "worktree_status",
          description: "Worktree status",
          input: Schema.Struct({}),
          options: { namespace: "worktree" },
          execute: (_input, context) =>
            Effect.sync(() => {
              codemode = context.codemode
              return { content: "clean" }
            }),
        }),
      )
      const snapshot = yield* tools.snapshot()
      const events = yield* captureToolEvents(sessionID)
      const step = yield* beginStep({
        sessionID,
        assistantMessageID,
        executeTool: (input) => snapshot.execute(input),
      })
      const service = yield* SessionToolExecution.Service
      const registration = yield* service.active(sessionID)
      const result = yield* registration.execute({ tool: "worktree_worktree_status", input: {} })
      yield* step.release
      const outcome = yield* Fiber.join(step.fiber)
      yield* events.unsubscribe

      expect(result.status).toBe("completed")
      if (result.status !== "completed") return
      expect(result.callID.startsWith("call_")).toBe(true)
      expect(result.content).toEqual([{ type: "text", text: "clean" }])
      expect(codemode).toBe(true)
      expect(events.items.map((event) => event.type)).toEqual([
        "session.tool.input.started",
        "session.tool.called",
        "session.tool.success",
      ])
      expect(events.items[0]?.data).toMatchObject({
        name: "worktree_worktree_status",
        displayOnly: true,
      })
      expect(events.items[2]?.data).toMatchObject({
        executed: false,
        content: [{ type: "text", text: "clean" }],
      })
      expect(outcome).toEqual(SessionStep.Outcome.Completed({ needsContinuation: false }))
    }),
  )

  it.effect("publishes Failed and returns structured errors for Tool.Error and permission denial", () =>
    Effect.gen(function* () {
      const sessionID = Session.ID.create()
      const assistantMessageID = SessionMessage.ID.create()
      yield* prepareSession(sessionID)
      const tools = yield* Tool.Service
      const permissions = yield* Permission.Service
      yield* tools.transform((editor) => {
        editor.add({
          name: "failing",
          description: "Fails",
          input: Schema.Struct({}),
          options: { codemode: false },
          execute: () => Effect.fail(new Tool.Error({ message: "boom", metadata: { stage: "fail" } })),
        })
        editor.add({
          name: "gated",
          description: "Gated",
          input: Schema.Struct({}),
          options: { codemode: false },
          execute: (_input, context) =>
            permissions
              .assert({ action: "gated", resources: ["*"], ...Permission.invocation(context) })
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
      const service = yield* SessionToolExecution.Service
      const registration = yield* service.active(sessionID)
      const failing = yield* registration.execute({ tool: "failing", input: {}, callID: "call_fail" })
      const gated = yield* registration.execute({ tool: "gated", input: {}, callID: "call_gated" })
      yield* step.release
      const outcome = yield* Fiber.join(step.fiber)
      yield* events.unsubscribe

      expect(failing).toEqual({
        status: "error",
        callID: "call_fail",
        error: { message: "boom", type: "tool.execution" },
        metadata: { stage: "fail" },
      })
      expect(gated).toEqual({
        status: "error",
        callID: "call_gated",
        error: { message: "Permission denied: gated", type: "permission.rejected" },
      })
      expect(outcome).toEqual(SessionStep.Outcome.Completed({ needsContinuation: false }))
      const failed = events.items.filter((event) => event.type === "session.tool.failed")
      expect(failed).toHaveLength(2)
      expect(failed[0]?.data).toMatchObject({
        id: "call_fail",
        executed: false,
        error: { type: "tool.execution", message: "boom" },
        metadata: { stage: "fail" },
      })
      expect(failed[1]?.data).toMatchObject({
        id: "call_gated",
        executed: false,
        error: { type: "permission.rejected", message: "Permission denied: gated" },
      })
    }),
  )

  it.effect("cancels an in-flight external tool through its cancel handle when the step is interrupted", () =>
    Effect.gen(function* () {
      const sessionID = Session.ID.create()
      const assistantMessageID = SessionMessage.ID.create()
      yield* prepareSession(sessionID)
      const tools = yield* Tool.Service
      const started = yield* Deferred.make<void>()
      const cancelled = yield* Deferred.make<void>()
      const releaseTool = yield* Deferred.make<void>()
      yield* tools.transform((editor) =>
        editor.add({
          name: "waiter",
          description: "Waits for cancel",
          input: Schema.Struct({}),
          options: { codemode: false },
          execute: (_input, context) =>
            Effect.gen(function* () {
              yield* Deferred.succeed(started, undefined)
              if (context.cancel !== undefined) yield* context.cancel
              yield* Deferred.succeed(cancelled, undefined)
              yield* Deferred.await(releaseTool)
              return { content: "stopped" }
            }),
        }),
      )
      const snapshot = yield* tools.snapshot()
      const events = yield* captureToolEvents(sessionID)
      const step = yield* beginStep({
        sessionID,
        assistantMessageID,
        executeTool: (input) => snapshot.execute(input),
      })
      const service = yield* SessionToolExecution.Service
      const registration = yield* service.active(sessionID)
      const call = yield* registration
        .execute({ tool: "waiter", input: {}, callID: "call_wait" })
        .pipe(Effect.forkChild)
      yield* Deferred.await(started)
      yield* Fiber.interrupt(step.fiber)
      yield* Deferred.await(cancelled)
      yield* Deferred.succeed(releaseTool, undefined)
      const result = yield* Fiber.join(call)
      yield* events.unsubscribe
      expect(result.status).toBe("error")
      if (result.status !== "error") return
      expect(result.callID).toBe("call_wait")
      expect(result.error.type).toBe("aborted")
      expect(events.items.map((event) => event.type)).toEqual([
        "session.tool.input.started",
        "session.tool.called",
        "session.tool.failed",
      ])
      expect(events.items[2]?.data).toMatchObject({
        id: "call_wait",
        executed: false,
        error: { type: "aborted", message: "Tool execution interrupted" },
      })
    }),
  )

  it.effect("rejects a duplicate call id without executing the tool twice", () =>
    Effect.gen(function* () {
      const sessionID = Session.ID.create()
      const assistantMessageID = SessionMessage.ID.create()
      yield* prepareSession(sessionID)
      const tools = yield* Tool.Service
      let executions = 0
      yield* tools.transform((editor) =>
        editor.add({
          name: "once",
          description: "Counts executions",
          input: Schema.Struct({}),
          options: { codemode: false },
          execute: () =>
            Effect.sync(() => {
              executions++
              return { content: "ok" }
            }),
        }),
      )
      const snapshot = yield* tools.snapshot()
      const events = yield* captureToolEvents(sessionID)
      const step = yield* beginStep({
        sessionID,
        assistantMessageID,
        executeTool: (input) => snapshot.execute(input),
      })
      const service = yield* SessionToolExecution.Service
      const registration = yield* service.active(sessionID)
      const first = yield* registration.execute({ tool: "once", input: {}, callID: "call_dup" })
      const second = yield* registration.execute({ tool: "once", input: {}, callID: "call_dup" })
      yield* step.release
      const outcome = yield* Fiber.join(step.fiber)
      yield* events.unsubscribe

      expect(first.status).toBe("completed")
      expect(second).toEqual({
        status: "error",
        callID: "call_dup",
        error: { message: "Tool call id is already in use: call_dup", type: "tool.execution" },
      })
      expect(executions).toBe(1)
      expect(events.items.filter((event) => event.type === "session.tool.input.started")).toHaveLength(1)
      expect(events.items.filter((event) => event.type === "session.tool.success")).toHaveLength(1)
      expect(outcome).toEqual(SessionStep.Outcome.Completed({ needsContinuation: false }))
    }),
  )

  it.effect("blocks tools on the last step except the ends-turn tool, with no events for blocked calls", () =>
    Effect.gen(function* () {
      const sessionID = Session.ID.create()
      const assistantMessageID = SessionMessage.ID.create()
      yield* prepareSession(sessionID)
      const tools = yield* Tool.Service
      yield* tools.transform((editor) => {
        editor.add({
          name: "blocked",
          description: "Blocked",
          input: Schema.Struct({}),
          options: { codemode: false },
          execute: () => Effect.succeed({ content: "blocked" }),
        })
        editor.add({
          name: "allowed",
          description: "Allowed ends-turn tool",
          input: Schema.Struct({}),
          options: { codemode: false },
          execute: () => Effect.succeed({ content: "allowed" }),
        })
      })
      const snapshot = yield* tools.snapshot()
      const events = yield* captureToolEvents(sessionID)
      const step = yield* beginStep({
        sessionID,
        assistantMessageID,
        executeTool: (input) => snapshot.execute(input),
        lastStep: true,
        endsTurnTool: "allowed",
      })
      const service = yield* SessionToolExecution.Service
      const registration = yield* service.active(sessionID)
      const denied = yield* registration.execute({ tool: "blocked", input: {}, callID: "call_blocked" })
      const allowed = yield* registration.execute({ tool: "allowed", input: {}, callID: "call_allowed" })
      yield* step.release
      const outcome = yield* Fiber.join(step.fiber)
      yield* events.unsubscribe

      expect(denied).toEqual({
        status: "error",
        callID: "call_blocked",
        error: { message: "Tools are disabled on the last step.", type: "tool.execution" },
      })
      expect(allowed.status).toBe("completed")
      expect(events.items.map((event) => event.type)).toEqual([
        "session.tool.input.started",
        "session.tool.called",
        "session.tool.success",
      ])
      expect(events.items[0]?.data).toMatchObject({ id: "call_allowed" })
      expect(outcome).toEqual(SessionStep.Outcome.Completed({ needsContinuation: false }))
    }),
  )

  it.effect("fails unsettled external calls on step completion and returns an aborted error", () =>
    Effect.gen(function* () {
      const sessionID = Session.ID.create()
      const assistantMessageID = SessionMessage.ID.create()
      yield* prepareSession(sessionID)
      const tools = yield* Tool.Service
      const started = yield* Deferred.make<void>()
      const releaseTool = yield* Deferred.make<void>()
      yield* tools.transform((editor) =>
        editor.add({
          name: "slow",
          description: "Finishes after the step sweeps",
          input: Schema.Struct({}),
          options: { codemode: false },
          execute: () =>
            Effect.gen(function* () {
              yield* Deferred.succeed(started, undefined)
              yield* Deferred.await(releaseTool)
              return { content: "too late" }
            }),
        }),
      )
      const snapshot = yield* tools.snapshot()
      const events = yield* captureToolEvents(sessionID)
      const step = yield* beginStep({
        sessionID,
        assistantMessageID,
        executeTool: (input) => snapshot.execute(input),
      })
      const service = yield* SessionToolExecution.Service
      const registration = yield* service.active(sessionID)
      const call = yield* registration
        .execute({ tool: "slow", input: {}, callID: "call_slow" })
        .pipe(Effect.forkChild)
      yield* Deferred.await(started)
      yield* step.release
      const outcome = yield* Fiber.join(step.fiber)
      yield* Deferred.succeed(releaseTool, undefined)
      const result = yield* Fiber.join(call)
      yield* events.unsubscribe

      expect(result).toEqual({
        status: "error",
        callID: "call_slow",
        error: { message: "Tool call ended without a terminal update", type: "aborted" },
      })
      expect(events.items.map((event) => event.type)).toEqual([
        "session.tool.input.started",
        "session.tool.called",
        "session.tool.failed",
      ])
      expect(events.items[2]?.data).toMatchObject({
        id: "call_slow",
        executed: false,
        error: { type: "aborted", message: "Tool call ended without a terminal update" },
      })
      expect(outcome).toEqual(SessionStep.Outcome.Completed({ needsContinuation: false }))
    }),
  )
})

describe("Tool definitions", () => {
  it.effect("returns compiled JSON schemas and metadata for Effect-Schema, JSON-Schema, and namespaced tools", () =>
    Effect.gen(function* () {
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
          name: "worktree_status",
          description: "Worktree status",
          input: Schema.Struct({}),
          options: { namespace: "worktree", codemode: false },
          execute: () => Effect.succeed({ content: "ok" }),
        })
      })
      const definitions = yield* tools.definitions()
      const byId = new Map(definitions.map((definition) => [definition.id, definition]))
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
      expect(byId.get("worktree_worktree_status")).toMatchObject({
        id: "worktree_worktree_status",
        name: "worktree_status",
        namespace: "worktree",
        description: "Worktree status",
      })
    }),
  )
})
