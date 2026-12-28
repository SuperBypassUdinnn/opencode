export * as LiveUsage from "./live-usage.js"

import type { TokenUsage } from "@opencode/schema/token-usage"
import type { SessionMessage } from "../message.js"

/**
 * Latest progressive token occupancy of locally running assistant messages, keyed by assistant
 * message id. Progressive usage is only published as an ephemeral event, so message reads
 * overlay it onto running assistant messages that do not yet have durable tokens; this keeps
 * clients that load or reconnect mid-turn showing live occupancy immediately.
 */
const live = new Map<string, TokenUsage.Info>()

export function set(messageID: string, tokens: TokenUsage.Info) {
  live.set(messageID, tokens)
}

export function clear(messageID: string) {
  live.delete(messageID)
}

export function overlay(message: SessionMessage.Info): SessionMessage.Info
export function overlay(message: SessionMessage.MediaInfo): SessionMessage.MediaInfo
export function overlay(message: SessionMessage.Info | SessionMessage.MediaInfo) {
  if (message.type !== "assistant" || message.tokens !== undefined) return message
  const tokens = live.get(message.id)
  if (tokens === undefined) return message
  return { ...message, tokens }
}
