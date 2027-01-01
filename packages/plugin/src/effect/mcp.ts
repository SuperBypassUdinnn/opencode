import type { McpApi } from "@opencode/client/effect/api"
import type { Location } from "@opencode/schema/location"
import type { Mcp } from "@opencode/schema/mcp"
import type { Effect, Types } from "effect"
import type { Transform } from "./registration.js"

export interface MCPEditor {
  list(): readonly [string, Types.DeepMutable<Mcp.ServerConfig>][]
  get(name: string): Types.DeepMutable<Mcp.ServerConfig> | undefined
  set(name: string, config: Mcp.ServerConfig): void
  update(name: string, update: (config: Types.DeepMutable<Mcp.ServerConfig>) => void): void
  remove(name: string): void
}

export interface McpResourcesInput {
  readonly sessionID: string
  readonly server?: string
}
export interface McpResourcesOutput {
  readonly location: Location.PublicRef
  readonly data: Mcp.ResourceCatalog
}
export interface McpReadResourceInput {
  readonly sessionID: string
  readonly server: string
  readonly uri: string
}
export interface McpReadResourceOutput {
  readonly location: Location.PublicRef
  readonly data: Mcp.ResourceContent | undefined
}
export interface McpPromptsInput {
  readonly sessionID: string
  readonly server?: string
}
export interface McpPromptsOutput {
  readonly location: Location.PublicRef
  readonly data: ReadonlyArray<Mcp.Prompt>
}
export interface McpPromptInput {
  readonly sessionID: string
  readonly server: string
  readonly name: string
  readonly args?: Record<string, string>
}
export interface McpPromptOutput {
  readonly location: Location.PublicRef
  readonly data: Mcp.PromptResult | undefined
}

export interface MCPDomain extends Pick<McpApi<unknown>, "list"> {
  readonly transform: Transform<MCPEditor>
  readonly reload: () => Effect.Effect<void>
  readonly resources: (input: McpResourcesInput) => Effect.Effect<McpResourcesOutput, unknown>
  readonly readResource: (input: McpReadResourceInput) => Effect.Effect<McpReadResourceOutput, unknown>
  readonly prompts: (input: McpPromptsInput) => Effect.Effect<McpPromptsOutput, unknown>
  readonly prompt: (input: McpPromptInput) => Effect.Effect<McpPromptOutput, unknown>
}
