import type { McpApi } from "@opencode/client/promise/api"
import type { Mcp } from "@opencode/schema/mcp"
import type { Types } from "effect"
import type { Transform } from "./registration.js"
import type {
  McpPromptInput,
  McpPromptOutput,
  McpPromptsInput,
  McpPromptsOutput,
  McpReadResourceInput,
  McpReadResourceOutput,
  McpResourcesInput,
  McpResourcesOutput,
} from "../effect/mcp.js"

export interface MCPEditor {
  list(): readonly [string, Types.DeepMutable<Mcp.ServerConfig>][]
  get(name: string): Types.DeepMutable<Mcp.ServerConfig> | undefined
  set(name: string, config: Mcp.ServerConfig): void
  update(name: string, update: (config: Types.DeepMutable<Mcp.ServerConfig>) => void): void
  remove(name: string): void
}

export interface MCPDomain extends Pick<McpApi, "list"> {
  readonly transform: Transform<MCPEditor>
  readonly reload: () => Promise<void>
  readonly resources: (input: McpResourcesInput) => Promise<McpResourcesOutput>
  readonly readResource: (input: McpReadResourceInput) => Promise<McpReadResourceOutput>
  readonly prompts: (input: McpPromptsInput) => Promise<McpPromptsOutput>
  readonly prompt: (input: McpPromptInput) => Promise<McpPromptOutput>
}
