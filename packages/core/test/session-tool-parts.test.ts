import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { Session } from "@opencode/core/session"
import { SessionMessage } from "@opencode/core/session/message"
import { SessionToolParts } from "@opencode/core/session/tool-parts"
import { testEffect } from "./lib/effect"

const it = testEffect(SessionToolParts.layer)

const entry = (assistantMessageID: SessionMessage.ID): SessionToolParts.Registration => ({
  assistantMessageID,
  displayTool: {
    start: () => Effect.succeed(true),
    complete: () => Effect.succeed(true),
    fail: () => Effect.succeed(true),
  },
})

describe("Session tool parts", () => {
  it.effect("register then active returns the same registration inside a scope", () =>
    Effect.gen(function* () {
      const service = yield* SessionToolParts.Service
      const sessionID = Session.ID.make("ses-tool-parts-active")
      const assistantMessageID = SessionMessage.ID.create()
      const e = entry(assistantMessageID)
      yield* service.register(sessionID, e)
      const active = yield* service.active(sessionID)
      expect(active).toBe(e)
    }),
  )

  it.effect("active fails with NoActiveStep after the registering scope closes", () =>
    Effect.gen(function* () {
      const service = yield* SessionToolParts.Service
      const sessionID = Session.ID.make("ses-tool-parts-release")
      const assistantMessageID = SessionMessage.ID.create()
      yield* Effect.gen(function* () {
        yield* service.register(sessionID, entry(assistantMessageID))
        const active = yield* service.active(sessionID)
        expect(active.assistantMessageID).toEqual(assistantMessageID)
      }).pipe(Effect.scoped)
      const released = yield* service.active(sessionID).pipe(
        Effect.catchTag("SessionToolPart.NoActiveStep", () => Effect.succeed(true)),
      )
      expect(released).toBe(true)
    }),
  )

  it.effect("a second register replaces the first within the same scope", () =>
    Effect.gen(function* () {
      const service = yield* SessionToolParts.Service
      const sessionID = Session.ID.make("ses-tool-parts-replace")
      const first = SessionMessage.ID.create()
      const second = SessionMessage.ID.create()
      yield* service.register(sessionID, entry(first))
      yield* service.register(sessionID, entry(second))
      const active = yield* service.active(sessionID)
      expect(active.assistantMessageID).toEqual(second)
    }),
  )
})
