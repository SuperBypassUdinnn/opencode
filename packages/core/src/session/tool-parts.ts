export * as SessionToolParts from "./tool-parts.js"

import { Context, Effect, Layer, Schema, type Scope } from "effect"
import type { Tool } from "../tool.js"
import { Session } from "../session.js"
import { SessionMessage } from "./message.js"
import { makeLocationNode } from "@opencode/util/effect/app-node"

export class NoActiveStep extends Schema.TaggedError<NoActiveStep>()("SessionToolPart.NoActiveStep", {}) {}

export interface Registration {
  readonly assistantMessageID: SessionMessage.ID
  readonly displayTool: {
    readonly start: (input: {
      readonly id: string
      readonly name: string
      readonly input?: Readonly<Record<string, unknown>>
    }) => Effect.Effect<boolean>
    readonly complete: (input: {
      readonly id: string
      readonly output?: string
      readonly metadata?: Tool.Metadata | undefined
    }) => Effect.Effect<boolean>
    readonly fail: (input: {
      readonly id: string
      readonly message: string
    }) => Effect.Effect<boolean>
  }
}

export interface Interface {
  readonly register: (
    sessionID: Session.ID,
    entry: Registration,
  ) => Effect.Effect<void, never, Scope.Scope>
  readonly active: (sessionID: Session.ID) => Effect.Effect<Registration, NoActiveStep>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Session/ToolParts") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const registry = new Map<Session.ID, Registration>()
    const register = Effect.fn("SessionToolParts.register")(function* (sessionID: Session.ID, entry: Registration) {
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          registry.set(sessionID, entry)
        }),
        () =>
          Effect.sync(() => {
            if (registry.get(sessionID) === entry) {
              registry.delete(sessionID)
            }
          }),
      )
    })
    const active = Effect.fn("SessionToolParts.active")(function* (sessionID: Session.ID) {
      const entry = registry.get(sessionID)
      if (entry === undefined) return yield* Effect.fail(new NoActiveStep())
      return entry
    })
    return Service.of({ register, active })
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [],
})
