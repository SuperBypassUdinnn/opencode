import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { SessionEvent } from "../src/session-event.js"
import { SessionMessage } from "../src/session-message.js"

const completedTool = {
  status: "completed" as const,
  input: {},
  content: [{ type: "text", text: "ok" }],
}

describe("displayOnly tool part marker", () => {
  test("AssistantTool decodes displayOnly when present and is undefined when absent", () => {
    const decode = Schema.decodeUnknownSync(SessionMessage.AssistantTool)
    const encode = Schema.encodeSync(SessionMessage.AssistantTool)

    const withMarker = {
      type: "tool",
      id: "tool_1",
      name: "echo",
      executed: true,
      state: completedTool,
      time: { created: 0, ran: 0, completed: 0 },
      displayOnly: true,
    }

    expect(decode(withMarker).displayOnly).toBe(true)
    expect(encode(decode(withMarker))).toMatchObject({ displayOnly: true })

    const withoutMarker = {
      type: "tool",
      id: "tool_2",
      name: "echo",
      executed: true,
      state: completedTool,
      time: { created: 0, ran: 0, completed: 0 },
    }

    expect(decode(withoutMarker).displayOnly).toBeUndefined()
  })

  test("session.tool.input.started round trips displayOnly", () => {
    const decode = Schema.decodeUnknownSync(SessionEvent.Tool.Input.Started.data)
    const encode = Schema.encodeSync(SessionEvent.Tool.Input.Started.data)

    const withMarker = {
      sessionID: "ses_display",
      assistantMessageID: "msg_display",
      id: "tool_1",
      name: "echo",
      displayOnly: true,
    }

    expect(decode(withMarker).displayOnly).toBe(true)
    expect(encode(decode(withMarker))).toEqual(withMarker)

    const withoutMarker = {
      sessionID: "ses_display",
      assistantMessageID: "msg_display",
      id: "tool_1",
      name: "echo",
    }

    expect(decode(withoutMarker).displayOnly).toBeUndefined()
  })
})
