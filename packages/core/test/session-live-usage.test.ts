import { describe, expect, test } from "bun:test"
import { ai, StreamEvent, Usage } from "@opencode/ai/effect"
import { ChatCompletions } from "@opencode/ai/apis"
import { TestLLM } from "../../ai/test/lib/testing"
import { Agent } from "@opencode/core/agent"
import { Bus } from "@opencode/core/bus"
import { Database } from "@opencode/core/database/database"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { EventTable } from "@opencode/core/event/sql"
import { Model } from "@opencode/core/model"
import { Project } from "@opencode/core/project"
import { ProjectTable } from "@opencode/core/project/sql"
import { Provider } from "@opencode/core/provider"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { SessionMessage } from "@opencode/core/session/message"
import { SessionProjector } from "@opencode/core/session/projector"
import { LiveUsage } from "@opencode/core/session/runner/live-usage"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import { createStreamEventPublisher } from "@opencode/core/session/runner/publish-stream-event"
import { SessionStep } from "@opencode/core/session/runner/step"
import { SessionTable } from "@opencode/core/session/sql"
import { SessionStore } from "@opencode/core/session/store"
import { SessionToolExecution } from "@opencode/core/session/tool-execution"
import { SessionToolParts } from "@opencode/core/session/tool-parts"
import { Snapshot } from "@opencode/core/snapshot"
import { ToolOutput } from "@opencode/core/tool-output"
import { Event } from "@opencode/schema/event"
import { Money } from "@opencode/schema/money"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { eq } from "drizzle-orm"
import { DateTime, Deferred, Effect, Fiber, Layer, Stream } from "effect"
import { languageModel } from "../../ai/test/lib/model"
import { testEffect } from "./lib/effect"

const assistant = (id: SessionMessage.ID, tokens?: SessionMessage.Assistant["tokens"]) =>
  SessionMessage.Assistant.make({
    id,
    type: "assistant",
    agent: Agent.ID.make("build"),
    model: { id: Model.ID.make("model"), providerID: Provider.ID.make("provider") },
    content: [],
    ...(tokens === undefined ? {} : { tokens }),
    time: { created: DateTime.makeUnsafe(0) },
  })

describe("LiveUsage.overlay", () => {
  test("overlays progressive tokens onto running assistants without overriding durable tokens", () => {
    const id = SessionMessage.ID.create()
    const running = assistant(id)
    const liveTokens = { input: 1200, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
    const durableTokens = { input: 600, output: 20, reasoning: 5, cache: { read: 600, write: 0 } }

    LiveUsage.set(id, liveTokens)
    expect(LiveUsage.overlay(running)).toMatchObject({ tokens: liveTokens })
    expect(LiveUsage.overlay(assistant(id, durableTokens))).toMatchObject({ tokens: durableTokens })

    LiveUsage.clear(id)
    expect(LiveUsage.overlay(running)).toEqual(running)
  })
})

describe("createStreamEventPublisher progressive usage", () => {
  test("publishes ephemeral session.step.usage, updates LiveUsage, and clears on failure", async () => {
    const sessionID = Session.ID.make("ses_live_usage_test")
    const assistantMessageID = SessionMessage.ID.create()
    const published: Array<{ readonly type: string; readonly data: unknown }> = []
    const bus: Pick<Bus.Interface, "publish"> = {
      publish: (definition, data) =>
        Effect.sync(() => {
          const event = { id: Event.ID.create(), type: definition.type, data } as Event.Payload<typeof definition>
          published.push({ type: definition.type, data })
          return event
        }),
    }
    const publisher = createStreamEventPublisher(bus, {
      sessionID,
      agent: Agent.ID.make("build"),
      model: { id: Model.ID.make("model"), providerID: Provider.ID.opencode },
      metadataKey: "google",
      started: 0,
      assistantMessageID,
    })

    await Effect.runPromise(
      publisher.publish(
        StreamEvent.usage({
          usage: new Usage({
            inputTokens: 1500,
            nonCachedInputTokens: 1500,
            totalTokens: 1500,
          }),
        }),
      ),
    )

    expect(published.map((item) => item.type)).toEqual(["session.step.started", "session.step.usage"])
    expect(published[1]?.data).toEqual({
      sessionID,
      assistantMessageID,
      tokens: { input: 1500, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    })
    const runningAssistant = assistant(assistantMessageID)
    expect(LiveUsage.overlay(runningAssistant)).toMatchObject({
      tokens: {
        input: 1500,
        output: 0,
        reasoning: 0,
        cache: { read: 0, write: 0 },
      },
    })

    await Effect.runPromise(publisher.failAssistant({ type: "aborted", message: "Stopped" }))
    await Effect.runPromise(publisher.publishStepFailure())
    expect(LiveUsage.overlay(runningAssistant)).toEqual(runningAssistant)
  })

  test("ignores zero-total progressive usage so earlier usage is not blanked out", async () => {
    const sessionID = Session.ID.make("ses_live_usage_zero_test")
    const assistantMessageID = SessionMessage.ID.create()
    const published: Array<{ readonly type: string; readonly data: unknown }> = []
    const bus: Pick<Bus.Interface, "publish"> = {
      publish: (definition, data) =>
        Effect.sync(() => {
          const event = { id: Event.ID.create(), type: definition.type, data } as Event.Payload<typeof definition>
          published.push({ type: definition.type, data })
          return event
        }),
    }
    const publisher = createStreamEventPublisher(bus, {
      sessionID,
      agent: Agent.ID.make("build"),
      model: { id: Model.ID.make("model"), providerID: Provider.ID.opencode },
      metadataKey: "google",
      started: 0,
      assistantMessageID,
    })

    await Effect.runPromise(
      publisher.publish(
        StreamEvent.usage({
          usage: new Usage({
            inputTokens: 0,
            nonCachedInputTokens: 0,
            totalTokens: 0,
          }),
        }),
      ),
    )

    expect(published).toEqual([])
    const runningAssistant = assistant(assistantMessageID)
    expect(LiveUsage.overlay(runningAssistant)).toEqual(runningAssistant)
  })
})

const it = testEffect(
  Layer.merge(
    AppNodeBuilder.build(
      LayerNode.group([
        Database.node,
        Bus.node,
        SessionProjector.node,
        SessionStore.node,
        ToolOutput.node,
        SessionToolExecution.node,
        SessionToolParts.node,
      ]),
      [Bus.node.replace(Bus.configured({ persist: true }))],
    ),
    TestLLM.layer(),
  ),
)

describe("SessionStep and SessionStore progressive usage integration", () => {
  it.effect("hydrates mid-turn SessionStore reads without mutating durable totals and clears overlay on Step.Ended", () =>
    Effect.gen(function* () {
      const database = yield* Database.Service
      const db = database.db
      const store = yield* SessionStore.Service
      const llm = yield* TestLLM.Test
      const sessionID = Session.ID.create()
      const assistantMessageID = SessionMessage.ID.create()
      const usageObserved = yield* Deferred.make<void>()
      const releaseFinish = yield* Deferred.make<void>()

      const steps = yield* SessionStep.make.pipe(
        Effect.provide(
          Layer.mock(Snapshot.Service)({
            capture: () => Effect.succeed(undefined),
            files: () => Effect.succeed([]),
          }),
        ),
      )

      yield* db
        .insert(ProjectTable)
        .values({ id: Project.ID.global, worktree: AbsolutePath.make("/project"), sandboxes: [] })
        .run()
      yield* db
        .insert(SessionTable)
        .values({ id: sessionID, project_id: Project.ID.global, slug: "live-usage", directory: "/project", version: "test" })
        .run()

      const model = SessionRunnerModel.resolved(
        languageModel({
          id: "test-model",
          provider: "test",
          api: ChatCompletions.with({ baseURL: "https://api.openai.com/v1", metadataKey: "openai" }),
        }),
        {
          capabilities: { tools: true, input: ["text"], output: ["text"] },
          limit: { context: 100_000, output: 1_000 },
          cost: [
            {
              input: Money.USDPerMillionTokens.make(1),
              output: Money.USDPerMillionTokens.make(2),
              cache: { read: Money.USDPerMillionTokens.make(0.1), write: Money.USDPerMillionTokens.make(0.5) },
            },
          ],
        },
      )

      yield* llm.push(
        Stream.fromIterable([
          StreamEvent.usage({
            usage: new Usage({
              inputTokens: 2400,
              nonCachedInputTokens: 2400,
              totalTokens: 2400,
            }),
          }),
        ]).pipe(
          Stream.concat(
            Stream.unwrap(
              Deferred.succeed(usageObserved, undefined).pipe(
                Effect.andThen(Deferred.await(releaseFinish)),
                Effect.as(
                  Stream.fromIterable([
                    StreamEvent.textStart({ id: "t1" }),
                    StreamEvent.textDelta({ id: "t1", text: "Done." }),
                    StreamEvent.textEnd({ id: "t1" }),
                    StreamEvent.finish({
                      reason: "stop",
                      usage: {
                        inputTokens: 2400,
                        nonCachedInputTokens: 600,
                        cacheReadInputTokens: 1800,
                        outputTokens: 20,
                        reasoningTokens: 5,
                        totalTokens: 2420,
                      },
                    }),
                  ]),
                ),
              ),
            ),
          ),
        ),
      )

      const fiber = yield* Effect.forkChild(
        steps.attempt({
          isLocationClosed: () => false,
          sessionID,
          assistantMessageID,
          agent: Agent.defaultID,
          model,
          prepared: {
            retry: () => Effect.void,
            request: ai.request({ model: model.model, prompt: "Stream usage" }),
            options: {},
            executeTool: () => Effect.succeed({ content: [{ type: "text", text: "ok" }] }),
          },
          lastStep: false,
          retry: () => Effect.succeed({ retry: false }),
          recoverContinuation: false,
          recoverOverflow: Effect.succeed(false),
          recoverSignature: Effect.succeed(false),
        }),
      )

      yield* Deferred.await(usageObserved)

      const midTurnMessages = yield* store.messages({ sessionID })
      expect(midTurnMessages).toHaveLength(1)
      expect(midTurnMessages[0]).toMatchObject({
        id: assistantMessageID,
        type: "assistant",
        tokens: { input: 2400, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      })

      const midTurnSession = yield* db.select().from(SessionTable).where(eq(SessionTable.id, sessionID)).get()
      expect(midTurnSession?.tokens_input).toBe(0)
      expect(midTurnSession?.tokens_output).toBe(0)
      expect(midTurnSession?.tokens_cache_read).toBe(0)
      expect(midTurnSession?.cost).toBe(0)

      const midTurnEvents = yield* db
        .select({ type: EventTable.type })
        .from(EventTable)
        .where(eq(EventTable.aggregate_id, sessionID))
        .all()
      expect(midTurnEvents.map((row) => row.type)).not.toContain("session.step.usage.1")

      yield* Deferred.succeed(releaseFinish, undefined)
      const outcome = yield* Fiber.join(fiber)
      expect(outcome).toEqual(SessionStep.Outcome.Completed({ needsContinuation: false }))

      const runningAssistant = assistant(assistantMessageID)
      expect(LiveUsage.overlay(runningAssistant)).toEqual(runningAssistant)

      const finalMessages = yield* store.messages({ sessionID })
      expect(finalMessages[0]).toMatchObject({
        id: assistantMessageID,
        type: "assistant",
        tokens: { input: 600, output: 15, reasoning: 5, cache: { read: 1800, write: 0 } },
      })

      const finalSession = yield* db.select().from(SessionTable).where(eq(SessionTable.id, sessionID)).get()
      expect(finalSession?.tokens_input).toBe(600)
      expect(finalSession?.tokens_output).toBe(15)
      expect(finalSession?.tokens_reasoning).toBe(5)
      expect(finalSession?.tokens_cache_read).toBe(1800)
      expect(finalSession?.cost).toBeGreaterThan(0)
    }),
  )
})
