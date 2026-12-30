import { expect } from "bun:test"
import { Session } from "@opencode/schema/session"
import { Effect, Schema } from "effect"
import { it } from "../../core/test/lib/effect"
import { ServerFetch } from "../src/fetch"

const SessionResponse = Schema.Struct({ data: Schema.toEncoded(Session.Info) })
const ConflictResponse = Schema.Struct({
  _tag: Schema.Literal("ConflictError"),
  resource: Schema.String,
  message: Schema.String,
})

const shadowMetadata = { source: "subagent", external: "agy", readOnly: true }

const makeClient = Effect.fn(function* () {
  const handler = yield* ServerFetch.make({
    app: { version: "test" },
    database: { path: ":memory:" },
    fs: { filewatcher: false },
    models: { fetch: false },
  })
  return (path: string, method: string, body?: unknown) =>
    Effect.promise(async () => {
      const response = await handler(
        new Request(`http://opencode.local${path}`, {
          method,
          headers: { "content-type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
      )
      const json = response.status === 204 ? undefined : await response.json()
      return { status: response.status, json }
    })
})

it.live("maps Session.ReadOnlyError to HTTP 409 ConflictError across mutation routes and allows passive writes", () =>
  Effect.gen(function* () {
    const request = yield* makeClient()
    const created = yield* request("/api/session", "POST", { metadata: shadowMetadata })
    expect(created.status).toBeLessThan(300)
    const id = Schema.decodeUnknownSync(SessionResponse)(created.json).data.id
    const expectedMessage = `Session is read-only (external: agy): ${id}`

    const blocked: ReadonlyArray<readonly [string, string, unknown]> = [
      [`/api/session/${id}/prompt`, "POST", { text: "hello" }],
      [`/api/session/${id}/shell`, "POST", { command: "true" }],
      [`/api/experimental/session/${id}/skill`, "POST", { id: "test-skill" }],
      [`/api/session/${id}/compact`, "POST", {}],
      [`/api/session/${id}/command`, "POST", { name: "help", text: "" }],
      [`/api/session/${id}/revert/stage`, "POST", { messageID: "msg_missing_1" }],
      [`/api/session/${id}/agent`, "POST", { agent: "plan" }],
      [`/api/session/${id}/model`, "POST", { model: { providerID: "openai", id: "gpt-5" } }],
      [`/api/session/${id}/synthetic`, "POST", { text: "wake", resume: true }],
      [`/api/session/${id}/synthetic`, "POST", { text: "default wake" }],
    ]

    for (const [path, method, body] of blocked) {
      const response = yield* request(path, method, body)
      expect(response.status).toBe(409)
      const error = Schema.decodeUnknownSync(ConflictResponse)(response.json)
      expect(error.resource).toBe(id)
      expect(error.message).toBe(expectedMessage)
    }

    const report = yield* request(`/api/session/${id}/synthetic`, "POST", { text: "report", resume: false })
    expect(report.status).toBeLessThan(300)

    const update = yield* request(`/api/session/${id}`, "PATCH", {
      title: "Shadow Audit",
      metadata: { ...shadowMetadata, state: "completed" },
      archived: true,
    })
    expect(update.status).toBe(204)

    const unarchive = yield* request(`/api/session/${id}`, "PATCH", { archived: false })
    expect(unarchive.status).toBe(204)

    const removed = yield* request(`/api/session/${id}`, "DELETE")
    expect(removed.status).toBe(204)
  }).pipe(Effect.scoped),
)
