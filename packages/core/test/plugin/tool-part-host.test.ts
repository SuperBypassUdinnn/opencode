import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { PluginHost } from "@opencode/core/plugin/host"
import { Session } from "@opencode/core/session"
import { SessionMessage } from "@opencode/core/session/message"
import { SessionToolParts } from "@opencode/core/session/tool-parts"
import { makePluginTestLayer } from "./fixture"
import { testEffect } from "../lib/effect"

const it = testEffect(makePluginTestLayer())

describe("PluginHost session.toolPart", () => {
  it.effect("exposes start/complete/fail, fails with NoActiveStep when idle, and forwards to active step", () =>
    Effect.gen(function* () {
      const ctx = yield* PluginHost.make({ list: () => Effect.succeed([]) }, "tool-part-host-test")
      expect(typeof ctx.session.toolPart.start).toBe("function")
      expect(typeof ctx.session.toolPart.complete).toBe("function")
      expect(typeof ctx.session.toolPart.fail).toBe("function")

      const created = yield* ctx.session.create({ title: "tool part host test" })
      const sessionID = Session.ID.make(created.id)

      // No active step: Effect surface fails with NoActiveStep.
      const idle = yield* ctx.session.toolPart
        .start({ sessionID, id: "call_idle", name: "run_command" })
        .pipe(Effect.catchTag("SessionToolPart.NoActiveStep", () => Effect.succeed("no-active-step" as const)))
      expect(idle).toBe("no-active-step")

      // Cross-location resolution is code-identical to sessionForms and is
      // exercised live in Phase 2b; here we register directly on this location.
      const toolParts = yield* SessionToolParts.Service
      const calls: Array<{ readonly id: string; readonly name: string }> = []
      yield* toolParts.register(sessionID, {
        assistantMessageID: SessionMessage.ID.create(),
        displayTool: {
          start: (input) =>
            Effect.sync(() => {
              calls.push({ id: input.id, name: input.name })
              return true
            }),
          complete: () => Effect.succeed(true),
          fail: () => Effect.succeed(true),
        },
      })
      const started = yield* ctx.session.toolPart.start({ sessionID, id: "call_live", name: "run_command" })
      expect(started).toBe(true)
      expect(calls).toEqual([{ id: "call_live", name: "run_command" }])
    }),
  )
})
