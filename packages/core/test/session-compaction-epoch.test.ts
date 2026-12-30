import { describe, expect, test } from "bun:test"
import { ChatCompletions } from "@opencode/ai/apis"
import { Agent } from "@opencode/schema/agent"
import { Money } from "@opencode/schema/money"
import { Session } from "@opencode/schema/session"
import { SessionMessage } from "@opencode/schema/session-message"
import { Location } from "@opencode/core/location"
import { PluginHooks } from "@opencode/core/plugin/hooks"
import { Project } from "@opencode/core/project"
import { AbsolutePath } from "@opencode/schema/schema"
import { SessionContext } from "@opencode/core/session/context"
import { SessionModelRequest } from "@opencode/core/session/model-request"
import { SessionModelTransport } from "@opencode/core/session/model-transport"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import { Context, DateTime, Effect } from "effect"
import { HttpClientRequest, HttpClientResponse } from "effect/http"
import { testEffect } from "./lib/effect"
import { PluginTestLayer } from "./plugin/fixture"
import { languageModel } from "../../ai/test/lib/model"

const it = testEffect(PluginTestLayer)

const created = DateTime.makeUnsafe(0)
const session = Session.Info.make({
  id: Session.ID.make("ses_compaction_epoch"),
  projectID: Project.ID.global,
  cost: Money.USD.zero,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created, updated: created },
  location: Location.Ref.make({ directory: AbsolutePath.make("/project") }),
})

const model = SessionRunnerModel.resolved(
  languageModel({
    id: "gpt-5.5",
    provider: "test",
    api: ChatCompletions.with({ baseURL: "https://api.openai.com/v1" }),
  }),
  {
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    cost: [],
    limit: { context: 200_000, output: 32_000 },
  },
)

const transport = SessionModelTransport.Service.of({
  context: () => Context.empty(),
  close: () => Effect.void,
  closeAll: Effect.void,
})

const EPOCH_HEADER = "x-opencode-compaction-epoch"
const compactionID = SessionMessage.ID.make("msg_cmp_1")

const userMessage = (id: string, text = "hello"): SessionMessage.User =>
  SessionMessage.User.make({
    id: SessionMessage.ID.make(id),
    type: "user",
    text,
    time: { created },
  })

const completedCompaction = (id = "msg_cmp_1"): SessionMessage.CompactionCompleted =>
  SessionMessage.CompactionCompleted.make({
    id: SessionMessage.ID.make(id),
    type: "compaction",
    status: "completed",
    reason: "auto",
    summary: "summary",
    time: { created },
  })

const runningCompaction = (id = "msg_cmp_running"): SessionMessage.CompactionRunning =>
  SessionMessage.CompactionRunning.make({
    id: SessionMessage.ID.make(id),
    type: "compaction",
    status: "running",
    reason: "auto",
    summary: "",
    time: { created },
  })

const failedCompaction = (id = "msg_cmp_failed"): SessionMessage.CompactionFailed =>
  SessionMessage.CompactionFailed.make({
    id: SessionMessage.ID.make(id),
    type: "compaction",
    status: "failed",
    reason: "auto",
    error: { type: "compaction.failed", message: "boom" },
    time: { created },
  })

describe("SessionContext.compactionEpochFromMessages", () => {
  test("returns undefined for empty history", () => {
    expect(SessionContext.compactionEpochFromMessages([])).toBeUndefined()
  })

  test("returns id when head message is a completed compaction", () => {
    expect(SessionContext.compactionEpochFromMessages([completedCompaction("msg_cmp_1"), userMessage("msg_u1")])).toBe(
      compactionID,
    )
  })

  test("returns undefined when head message is a normal user message", () => {
    expect(SessionContext.compactionEpochFromMessages([userMessage("msg_u1"), completedCompaction("msg_cmp_1")])).toBe(
      undefined,
    )
  })

  test("returns undefined when head message is a running compaction", () => {
    expect(SessionContext.compactionEpochFromMessages([runningCompaction()])).toBeUndefined()
  })

  test("returns undefined when head message is a failed compaction", () => {
    expect(SessionContext.compactionEpochFromMessages([failedCompaction()])).toBeUndefined()
  })
})

describe("SessionModelRequest compaction epoch header", () => {
  it.effect("emits x-opencode-compaction-epoch: none on primary requests when compactionEpoch is undefined", () =>
    Effect.gen(function* () {
      const hooks = yield* PluginHooks.Service
      let seenModelHeader: string | undefined
      const seenHttpHeaders: Array<string | null> = []
      yield* hooks.register("session", "model.request", (event) =>
        Effect.sync(() => {
          seenModelHeader = event.headers[EPOCH_HEADER]
        }),
      )
      yield* hooks.register("session", "http.request", (event) =>
        Effect.sync(() => {
          seenHttpHeaders.push(event.request.headers.get(EPOCH_HEADER))
        }),
      )
      const requests = yield* SessionModelRequest.Service.pipe(Effect.provide(SessionModelRequest.layer))
      const prepared = yield* requests.primary({
        session,
        agent: Agent.ID.make("build"),
        model,
        system: [],
        messages: [],
      })

      expect(prepared.request.http?.headers?.[EPOCH_HEADER]).toBe("none")
      expect(seenModelHeader).toBe("none")

      const http = prepared.options.http
      if (!http) throw new Error("Expected HTTP middleware")
      yield* http(
        HttpClientRequest.post("https://example.test/v1/chat/completions").pipe(
          HttpClientRequest.setHeaders(prepared.request.http?.headers ?? {}),
        ),
        (request) => Effect.succeed(HttpClientResponse.fromWeb(request, new Response("{}", { status: 200 }))),
      )
      expect(seenHttpHeaders).toEqual(["none"])
    }).pipe(Effect.provideService(SessionModelTransport.Service, transport)),
  )

  it.effect("emits x-opencode-compaction-epoch: <id> on primary requests when compactionEpoch is set", () =>
    Effect.gen(function* () {
      const hooks = yield* PluginHooks.Service
      let seenModelHeader: string | undefined
      yield* hooks.register("session", "model.request", (event) =>
        Effect.sync(() => {
          seenModelHeader = event.headers[EPOCH_HEADER]
        }),
      )
      const requests = yield* SessionModelRequest.Service.pipe(Effect.provide(SessionModelRequest.layer))
      const prepared = yield* requests.primary({
        session,
        agent: Agent.ID.make("build"),
        model,
        system: [],
        messages: [],
        compactionEpoch: compactionID,
      })

      expect(prepared.request.http?.headers?.[EPOCH_HEADER]).toBe(compactionID)
      expect(seenModelHeader).toBe(compactionID)
    }).pipe(Effect.provideService(SessionModelTransport.Service, transport)),
  )

  it.effect("emits matching x-opencode-compaction-epoch on compaction requests to preserve prefix parity", () =>
    Effect.gen(function* () {
      const requests = yield* SessionModelRequest.Service.pipe(Effect.provide(SessionModelRequest.layer))
      const withoutEpoch = yield* requests.compaction({
        session,
        agent: Agent.ID.make("build"),
        model,
        system: [],
        messages: [],
      })
      expect(withoutEpoch.request.http?.headers?.[EPOCH_HEADER]).toBe("none")

      const withEpoch = yield* requests.compaction({
        session,
        agent: Agent.ID.make("build"),
        model,
        system: [],
        messages: [],
        compactionEpoch: compactionID,
      })
      expect(withEpoch.request.http?.headers?.[EPOCH_HEADER]).toBe(compactionID)
    }).pipe(Effect.provideService(SessionModelTransport.Service, transport)),
  )

  it.effect("omits x-opencode-compaction-epoch on title and generate requests", () =>
    Effect.gen(function* () {
      const hooks = yield* PluginHooks.Service
      const seen = new Map<string, { present: boolean; value: string | undefined }>()
      yield* hooks.register("session", "model.request", (event) =>
        Effect.sync(() => {
          seen.set(event.kind, {
            present: EPOCH_HEADER in event.headers,
            value: event.headers[EPOCH_HEADER],
          })
        }),
      )
      const requests = yield* SessionModelRequest.Service.pipe(Effect.provide(SessionModelRequest.layer))

      for (const kind of ["title", "generate"] as const) {
        const withoutEpoch = yield* requests[kind]({
          session,
          agent: Agent.ID.make("build"),
          model,
          system: [],
          messages: [],
        })
        expect(withoutEpoch.request.http?.headers).not.toHaveProperty(EPOCH_HEADER)
        expect(seen.get(kind)).toEqual({ present: false, value: undefined })

        const withEpoch = yield* requests[kind]({
          session,
          agent: Agent.ID.make("build"),
          model,
          system: [],
          messages: [],
          compactionEpoch: compactionID,
        })
        expect(withEpoch.request.http?.headers).not.toHaveProperty(EPOCH_HEADER)
        expect(seen.get(kind)).toEqual({ present: false, value: undefined })
      }
    }).pipe(Effect.provideService(SessionModelTransport.Service, transport)),
  )
})
