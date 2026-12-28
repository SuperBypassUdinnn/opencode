export * as SessionToolExecution from "./tool-execution.js"

import { Context, Effect, Layer, Schema, type Scope } from "effect"
import type { Tool } from "../tool.js"
import { Session } from "../session.js"
import { SessionMessage } from "./message.js"
import { makeLocationNode } from "@opencode/util/effect/app-node"

export class NoActiveStep extends Schema.TaggedError<NoActiveStep>()("SessionToolExecution.NoActiveStep", {}) {}

export interface ExecuteInput {
  readonly tool: string
  readonly input: unknown
  readonly callID?: string
}

export type ExecuteResult =
  | {
      readonly status: "completed"
      readonly callID: string
      readonly content: ReadonlyArray<Tool.Content>
      readonly output?: unknown
      readonly metadata?: Tool.Metadata
    }
  | {
      readonly status: "error"
      readonly callID: string
      readonly error: { readonly message: string; readonly type?: string }
      readonly metadata?: Tool.Metadata
    }

export interface Registration {
  readonly assistantMessageID: SessionMessage.ID
  readonly execute: (input: ExecuteInput) => Effect.Effect<ExecuteResult>
}

export interface Interface {
  readonly register: (sessionID: Session.ID, entry: Registration) => Effect.Effect<void, never, Scope.Scope>
  readonly active: (sessionID: Session.ID) => Effect.Effect<Registration, NoActiveStep>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Session/ToolExecution") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const registry = new Map<Session.ID, Registration>()
    const register = Effect.fn("SessionToolExecution.register")(function* (sessionID: Session.ID, entry: Registration) {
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
    const active = Effect.fn("SessionToolExecution.active")(function* (sessionID: Session.ID) {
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
