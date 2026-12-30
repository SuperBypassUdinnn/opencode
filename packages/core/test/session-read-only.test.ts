import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { Agent } from "@opencode/schema/agent"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import { Skill } from "@opencode/schema/skill"
import { Bus } from "@opencode/core/bus"
import { CodeModeAgents } from "@opencode/core/codemode/agents"
import { Database } from "@opencode/core/database/database"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Location } from "@opencode/core/location"
import { Project } from "@opencode/core/project"
import { AbsolutePath } from "@opencode/core/schema"
import { ClosedError, ReadOnlyError } from "@opencode/core/session"
import type { SessionSchema } from "@opencode/core/session"
import * as Session from "@opencode/core/session"
import { SessionExecution } from "@opencode/core/session/execution"
import { SessionMessage } from "@opencode/core/session/message"
import { SessionProjector } from "@opencode/core/session/projector"
import { externalSource, isReadOnlyMetadata } from "@opencode/core/session/read-only"
import { requireNotReadOnly, requireWritable } from "@opencode/core/session/session"
import { SessionStore } from "@opencode/core/session/store"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { testEffect } from "./lib/effect"
import { globalProjectNode } from "./lib/project"

const sessionID = "ses_readonly_1" as SessionSchema.ID

const readOnlyInfo = (metadata: Record<string, unknown> | undefined) =>
  ({ id: sessionID, metadata } as unknown as SessionSchema.Info)

describe("isReadOnlyMetadata", () => {
  test("returns false when there is no metadata", () => {
    expect(isReadOnlyMetadata(undefined)).toBe(false)
  })

  test("returns false for an empty metadata record", () => {
    expect(isReadOnlyMetadata({})).toBe(false)
  })

  test("returns true when readOnly is true", () => {
    expect(isReadOnlyMetadata({ readOnly: true })).toBe(true)
  })

  test("returns false when readOnly is false", () => {
    expect(isReadOnlyMetadata({ readOnly: false })).toBe(false)
  })

  test("returns true when external is a non-empty string", () => {
    expect(isReadOnlyMetadata({ external: "agy" })).toBe(true)
  })

  test("returns true when external is a non-empty string alongside readOnly", () => {
    expect(isReadOnlyMetadata({ source: "subagent", external: "agy", readOnly: true })).toBe(true)
  })

  test("returns false when external is an empty string", () => {
    expect(isReadOnlyMetadata({ external: "" })).toBe(false)
  })

  test("returns false when external is whitespace only", () => {
    expect(isReadOnlyMetadata({ external: "   " })).toBe(false)
  })

  test("returns false when external is not a string", () => {
    expect(isReadOnlyMetadata({ external: 123 })).toBe(false)
  })
})

describe("externalSource", () => {
  test("returns undefined when there is no metadata", () => {
    expect(externalSource(undefined)).toBeUndefined()
  })

  test("returns undefined when there is no external field", () => {
    expect(externalSource({ readOnly: true })).toBeUndefined()
  })

  test("returns the trimmed external source", () => {
    expect(externalSource({ external: "agy" })).toBe("agy")
  })

  test("trims surrounding whitespace from the external source", () => {
    expect(externalSource({ external: "  agy  " })).toBe("agy")
  })

  test("returns undefined when external is empty", () => {
    expect(externalSource({ external: "" })).toBeUndefined()
  })

  test("returns undefined when external is whitespace only", () => {
    expect(externalSource({ external: "   " })).toBeUndefined()
  })

  test("returns undefined when external is not a string", () => {
    expect(externalSource({ external: 123 })).toBeUndefined()
  })

  test("returns the external source alongside readOnly", () => {
    expect(externalSource({ source: "subagent", external: "agy", readOnly: true })).toBe("agy")
  })
})

describe("ReadOnlyError", () => {
  test("is exported from the session barrel as Session.ReadOnlyError", () => {
    expect(Session.ReadOnlyError).toBe(ReadOnlyError)
  })

  test("renders a message without external when external is absent", () => {
    const error = new ReadOnlyError({ sessionID })
    expect(error._tag).toBe("Session.ReadOnlyError")
    expect(error.sessionID).toBe(sessionID)
    expect(error.external).toBeUndefined()
    expect(error.message).toBe(`Session is read-only: ${sessionID}`)
  })

  test("renders a message with external when external is present", () => {
    const error = new ReadOnlyError({ sessionID, external: "agy" })
    expect(error._tag).toBe("Session.ReadOnlyError")
    expect(error.sessionID).toBe(sessionID)
    expect(error.external).toBe("agy")
    expect(error.message).toBe(`Session is read-only (external: agy): ${sessionID}`)
  })
})

describe("requireWritable", () => {
  test("fails with Session.ReadOnlyError when readOnly is true", async () => {
    let error: unknown
    try {
      await Effect.runPromise(requireWritable(readOnlyInfo({ readOnly: true })))
    } catch (err) {
      error = err
    }
    expect(error).toBeInstanceOf(ReadOnlyError)
    if (error instanceof ReadOnlyError) {
      expect(error._tag).toBe("Session.ReadOnlyError")
      expect(error.sessionID).toBe(sessionID)
      expect(error.external).toBeUndefined()
      expect(error.message).toBe(`Session is read-only: ${sessionID}`)
    }
  })

  test("fails with Session.ReadOnlyError carrying the external source", async () => {
    let error: unknown
    try {
      await Effect.runPromise(requireWritable(readOnlyInfo({ source: "subagent", external: "agy", readOnly: true })))
    } catch (err) {
      error = err
    }
    expect(error).toBeInstanceOf(ReadOnlyError)
    if (error instanceof ReadOnlyError) {
      expect(error.external).toBe("agy")
      expect(error.message).toBe(`Session is read-only (external: agy): ${sessionID}`)
    }
  })

  test("fails with Session.ReadOnlyError when external is a non-empty string", async () => {
    let error: unknown
    try {
      await Effect.runPromise(requireWritable(readOnlyInfo({ external: "agy" })))
    } catch (err) {
      error = err
    }
    expect(error).toBeInstanceOf(ReadOnlyError)
    if (error instanceof ReadOnlyError) {
      expect(error.external).toBe("agy")
    }
  })

  test("succeeds when external is empty", async () => {
    const session = readOnlyInfo({ external: "" })
    expect(await Effect.runPromise(requireWritable(session))).toBe(session)
  })

  test("succeeds when external is whitespace only", async () => {
    const session = readOnlyInfo({ external: "   " })
    expect(await Effect.runPromise(requireWritable(session))).toBe(session)
  })

  test("succeeds when metadata is absent", async () => {
    const session = readOnlyInfo(undefined)
    expect(await Effect.runPromise(requireWritable(session))).toBe(session)
  })

  test("succeeds for a normal writable session", async () => {
    const session = readOnlyInfo({})
    expect(await Effect.runPromise(requireWritable(session))).toBe(session)
  })

  test("fails with Session.ClosedError for a closed worker session", async () => {
    const session = readOnlyInfo(CodeModeAgents.closedMetadata(sessionID, undefined))
    let error: unknown
    try {
      await Effect.runPromise(requireWritable(session))
    } catch (err) {
      error = err
    }
    expect(error).toBeInstanceOf(ClosedError)
  })
})

describe("requireNotReadOnly", () => {
  test("fails with Session.ReadOnlyError when readOnly is true", async () => {
    let error: unknown
    try {
      await Effect.runPromise(requireNotReadOnly(readOnlyInfo({ readOnly: true })))
    } catch (err) {
      error = err
    }
    expect(error).toBeInstanceOf(ReadOnlyError)
  })

  test("succeeds for a closed worker session without external/readOnly metadata", async () => {
    const session = readOnlyInfo(CodeModeAgents.closedMetadata(sessionID, undefined))
    expect(await Effect.runPromise(requireNotReadOnly(session))).toBe(session)
  })
})

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([Database.node, Bus.node, SessionProjector.node, SessionStore.node, Session.node]),
    [
      Bus.node.replace(Bus.configured({ persist: true })),
      Project.node.replace(globalProjectNode),
      SessionExecution.node.replace(SessionExecution.noopLayer),
    ],
  ),
)

const location = Location.Ref.make({ directory: AbsolutePath.make("/project") })
const shadowMetadata = { source: "subagent", external: "agy", readOnly: true }

describe("Session service read-only enforcement", () => {
  it.effect("rejects every interactive mutation and wake path with Session.ReadOnlyError", () =>
    Effect.gen(function* () {
      const session = yield* Session.Service
      const created = yield* session.create({ location, metadata: shadowMetadata })

      const expectReadOnly = <A, E extends { readonly _tag: string }>(effect: Effect.Effect<A, E>) =>
        Effect.flip(effect).pipe(
          Effect.map((error) => {
            expect(error).toBeInstanceOf(ReadOnlyError)
            expect(error._tag).toBe("Session.ReadOnlyError")
            if (error instanceof ReadOnlyError) {
              expect(error.sessionID).toBe(created.id)
              expect(error.external).toBe("agy")
              expect(error.message).toBe(`Session is read-only (external: agy): ${created.id}`)
            }
          }),
        )

      yield* expectReadOnly(session.prompt({ sessionID: created.id, text: "hello" }))
      yield* expectReadOnly(session.shell({ sessionID: created.id, command: "true" }))
      yield* expectReadOnly(session.skill({ sessionID: created.id, skill: Skill.ID.make("test-skill") }))
      yield* expectReadOnly(session.compact({ sessionID: created.id }))
      yield* expectReadOnly(session.resume(created.id))
      yield* expectReadOnly(session.command({ sessionID: created.id, command: "help", text: "" }))
      yield* expectReadOnly(session.revert.stage({ sessionID: created.id, messageID: SessionMessage.ID.create() }))
      yield* expectReadOnly(session.switchAgent({ sessionID: created.id, agent: Agent.ID.make("plan") }))
      yield* expectReadOnly(
        session.switchModel({
          sessionID: created.id,
          model: { providerID: Provider.ID.make("openai"), id: Model.ID.make("gpt-5") },
        }),
      )
      yield* expectReadOnly(session.synthetic({ sessionID: created.id, text: "wake", resume: true }))
      yield* expectReadOnly(session.synthetic({ sessionID: created.id, text: "default wake" }))
    }),
  )

  it.effect("allows passive synthetic reports and lifecycle operations on a read-only session", () =>
    Effect.gen(function* () {
      const session = yield* Session.Service
      const created = yield* session.create({ location, metadata: shadowMetadata })

      const admitted = yield* session.synthetic({
        sessionID: created.id,
        text: "child report",
        metadata: { state: "completed" },
        resume: false,
      })
      expect(admitted.sessionID).toBe(created.id)
      expect(admitted.type).toBe("synthetic")

      const nextMetadata = { ...shadowMetadata, state: "completed" }
      yield* session.setMetadata({ sessionID: created.id, metadata: nextMetadata })
      expect((yield* session.get(created.id)).metadata).toEqual(nextMetadata)

      yield* session.rename({ sessionID: created.id, title: "Shadow Audit" })
      expect((yield* session.get(created.id)).title).toBe("Shadow Audit")

      yield* session.archive(created.id)
      expect((yield* session.get(created.id)).time.archived).toBeDefined()

      yield* session.unarchive(created.id)
      expect((yield* session.get(created.id)).time.archived).toBeUndefined()

      yield* session.remove(created.id)
      expect((yield* Effect.flip(session.get(created.id)))._tag).toBe("Session.NotFoundError")
    }),
  )

  it.effect("omits external from ReadOnlyError when only readOnly: true is set", () =>
    Effect.gen(function* () {
      const session = yield* Session.Service
      const created = yield* session.create({ location, metadata: { readOnly: true } })
      const error = yield* Effect.flip(session.prompt({ sessionID: created.id, text: "hello" }))
      expect(error).toBeInstanceOf(ReadOnlyError)
      if (error instanceof ReadOnlyError) {
        expect(error.external).toBeUndefined()
        expect(error.message).toBe(`Session is read-only: ${created.id}`)
      }
    }),
  )
})
