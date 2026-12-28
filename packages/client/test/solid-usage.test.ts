import { describe, expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { createData } from "../src/solid"
import { OpenCode, type OpenCodeEvent, type SessionMessageInfo } from "../src/promise"
import { lastAssistantWithUsage } from "../src/solid/usage"

const assistant = (id: string, input: number): SessionMessageInfo => ({
  id,
  type: "assistant",
  agent: "build",
  model: { id: "model", providerID: "provider" },
  content: [],
  tokens: { input, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 0 },
})

describe("lastAssistantWithUsage", () => {
  test("tracks usage across undo and redo boundaries", () => {
    const messages = [assistant("msg_z", 10), assistant("msg_a", 30)]

    expect(lastAssistantWithUsage(messages)?.tokens.input).toBe(30)
    expect(lastAssistantWithUsage(messages, "msg_a")?.tokens.input).toBe(10)
    expect(lastAssistantWithUsage(messages, "msg_missing")).toBeUndefined()
    expect(lastAssistantWithUsage(messages)?.tokens.input).toBe(30)
  })

  test("resets usage at completed compaction until the next assistant reports it", () => {
    const compaction: SessionMessageInfo = {
      id: "msg_compaction",
      type: "compaction",
      status: "completed",
      reason: "manual",
      summary: "Current state",
      time: { created: 0 },
    }

    const messages = [assistant("msg_before", 30), compaction]

    expect(lastAssistantWithUsage(messages)).toBeUndefined()

    messages.push(assistant("msg_after", 5))
    expect(lastAssistantWithUsage(messages)?.tokens.input).toBe(5)
  })

  test("updates running assistant tokens on session.step.usage and reconciles on session.step.ended", () => {
    let listener: ((input: { details: OpenCodeEvent }) => void) | undefined
    const api = OpenCode.make({
      baseUrl: "http://opencode.local",
      fetch: async () => Response.json({}),
    })
    const setup = createRoot((dispose) => ({
      data: createData({
        api: () => api,
        directory: "/project",
        event: {
          on: () => () => {},
          listen: (fn) => {
            listener = fn
            return () => {}
          },
        },
      }),
      dispose,
    }))
    try {
      const emit = (details: OpenCodeEvent) => listener?.({ details })
      emit({
        id: "evt_1",
        type: "session.step.started",
        created: 1,
        data: {
          sessionID: "ses_live",
          assistantMessageID: "msg_run",
          agent: "build",
          model: { id: "model", providerID: "provider" },
          started: 1,
        },
      })
      expect(lastAssistantWithUsage(setup.data.session.message.list("ses_live"))).toBeUndefined()

      emit({
        id: "evt_2",
        type: "session.step.usage",
        created: 2,
        data: {
          sessionID: "ses_live",
          assistantMessageID: "msg_run",
          tokens: { input: 2400, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        },
      })
      expect(lastAssistantWithUsage(setup.data.session.message.list("ses_live"))?.tokens).toEqual({
        input: 2400,
        output: 0,
        reasoning: 0,
        cache: { read: 0, write: 0 },
      })

      emit({
        id: "evt_3",
        type: "session.step.ended",
        created: 3,
        data: {
          sessionID: "ses_live",
          assistantMessageID: "msg_run",
          finish: "stop",
          cost: 0,
          tokens: { input: 600, output: 20, reasoning: 5, cache: { read: 1800, write: 0 } },
        },
      })
      expect(lastAssistantWithUsage(setup.data.session.message.list("ses_live"))?.tokens).toEqual({
        input: 600,
        output: 20,
        reasoning: 5,
        cache: { read: 1800, write: 0 },
      })
    } finally {
      setup.dispose()
    }
  })
})
