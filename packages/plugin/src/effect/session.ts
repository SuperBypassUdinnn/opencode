import type { ExperimentalSessionApi, SessionApi } from "@opencode/client/effect/api"
import type { GenerationOptionsFields, SystemPart } from "@opencode/ai/effect"
import type { Agent } from "@opencode/schema/agent"
import type { Model } from "@opencode/schema/model"
import type { PromptInput } from "@opencode/schema/prompt-input"
import type { Session } from "@opencode/schema/session"
import type { SessionInbox } from "@opencode/schema/session-inbox"
import type { SessionError } from "@opencode/schema/session-error"
import type { SessionMessage } from "@opencode/schema/session-message"
import type { TokenUsage } from "@opencode/schema/token-usage"
import type { Tool } from "@opencode/schema/tool"
import type { Effect, JsonSchema, Types } from "effect"
import type { Message } from "../message.js"
import type { ModelHooks } from "./registration.js"

export interface SessionPrompt {
  readonly sessionID: Session.ID
  readonly messageID: SessionMessage.ID
  prompt: Types.DeepMutable<PromptInput.Prompt>
  metadata?: Record<string, unknown>
  delivery: SessionInbox.Delivery
}

/** Request overrides. Typed keys are generation settings; any other key is a provider option. */
export type SessionRequestOptions = Types.DeepMutable<GenerationOptionsFields> & Record<string, unknown>

/** A request message. `metadata` is the stored Session message's metadata, for reading only; it is not sent to the model. */
export type SessionRequestMessage = Message & { readonly metadata?: Record<string, unknown> }

export interface SessionRequest {
  readonly sessionID: Session.ID
  readonly model: Model.Ref
  /**
   * The instructions part keeps each source's text in `metadata.experimental.instructions` as `{ key, text }`. It is
   * not updated when a hook edits `text`. Experimental.
   */
  system: Array<SystemPart>
  messages: Array<SessionRequestMessage>
  options: SessionRequestOptions
}

export interface SessionContext extends SessionRequest {
  readonly agent: Agent.ID
  tools: Record<string, { description: string; input: JsonSchema.JsonSchema }>
}

export interface SessionCompactionResult {
  summary: string
  /** `native.messages`, when set, must be a provider replacement window; it replays instead of `summary`. */
  native?: SessionMessage.Native
  metadata?: Record<string, unknown>
  tokens?: TokenUsage.Info
}

export interface SessionCompaction extends SessionContext {
  /** Set to use this compaction and skip the model request. */
  result?: SessionCompactionResult
}

export interface SessionGenerate extends SessionContext {}

export interface SessionTitle extends SessionRequest {
  /** Set to use this title and skip the model request. */
  result?: string
}

/**
 * Why a Session request is being made. Auxiliary requests share the Session's
 * hook identity but need to be told apart from the agent loop.
 */
export type SessionRequestKind = "primary" | "compaction" | "title" | "generate"

/**
 * Runs whenever a Session resolves the model for a request, before anything is built for it. `model` starts as the
 * Session's or agent's selection; change it to serve this request with another model from the same provider, including
 * models hidden from the picker. The Session keeps its selection, and the request and its records use the new model.
 * Router models such as GitHub Copilot's Auto use it. Experimental.
 */
export interface SessionModelResolve {
  readonly sessionID: Session.ID
  readonly agent: Agent.ID
  readonly kind: SessionRequestKind
  model: Model.Ref
}

export interface SessionModelRequest {
  readonly sessionID: Session.ID
  readonly agent: Agent.ID
  readonly model: Model.Ref
  readonly kind: SessionRequestKind
  baseURL?: string
  headers: Record<string, string>
}

export interface SessionHttpRequest {
  readonly sessionID: Session.ID
  readonly agent: Agent.ID
  readonly model: Model.Ref
  readonly kind: SessionRequestKind
  request: Request
  response?: Response
}

export interface SessionHttpResponse {
  readonly sessionID: Session.ID
  readonly agent: Agent.ID
  readonly model: Model.Ref
  readonly kind: SessionRequestKind
  readonly request: Request
  response: Response
}

/**
 * Connection a WebSocket-backed request opens or reuses. Runs once per model call before the
 * Session's socket is selected; changing `url` or `headers` reopens the socket. Experimental.
 */
export interface SessionWebSocketHandshake {
  readonly sessionID: Session.ID
  readonly agent: Agent.ID
  readonly model: Model.Ref
  readonly kind: SessionRequestKind
  url: string
  headers: Record<string, string>
}

/**
 * Outbound frame about to be written to the Session's socket, after the provider driver has built
 * it. Replacing `frame` sends the replacement verbatim; the driver still tracks state from the
 * provider's replies, so a rewrite that changes protocol meaning is on the plugin. Experimental.
 */
export interface SessionWebSocketSend {
  readonly sessionID: Session.ID
  readonly agent: Agent.ID
  readonly model: Model.Ref
  readonly kind: SessionRequestKind
  frame: string
}

/**
 * Inbound frame read from the Session's socket, before the provider driver observes it. Replacing
 * `frame` hands the replacement to the driver verbatim. Experimental.
 */
export interface SessionWebSocketReceive {
  readonly sessionID: Session.ID
  readonly agent: Agent.ID
  readonly model: Model.Ref
  readonly kind: SessionRequestKind
  frame: string
}

export type SessionRetryDecision = { retry: false } | { retry: true; delay: number }

export interface SessionRetry {
  readonly sessionID: Session.ID
  readonly agent: Agent.ID
  readonly model: Model.Ref
  readonly error: SessionError.Error
  readonly attempt: number
  decision: SessionRetryDecision
}

/**
 * Background work still running for the idle Session or one of its descendants. `sessionID` is
 * the Session that owns the job: the idle Session itself, or a descendant such as a subagent child.
 */
export type SessionIdleBackground =
  | { readonly kind: "codemode"; readonly sessionID: Session.ID; readonly jobID: string }
  | {
      readonly kind: "shell"
      readonly sessionID: Session.ID
      readonly shellID: string
      readonly command: string
    }
  | {
      readonly kind: "subagent"
      readonly sessionID: Session.ID
      readonly childSessionID: Session.ID
      readonly agent: string
      readonly description: string
    }
  | {
      readonly kind: "image"
      readonly sessionID: Session.ID
      readonly path: string
      readonly model: string
    }
  | {
      readonly kind: "video"
      readonly sessionID: Session.ID
      readonly path: string
    }

/**
 * Runs when a Session finishes model work and has no pending input, just before it goes idle.
 * It does not run after interruption, failure, or control-only work such as a manual compaction.
 * Input admitted by the hook, such as a synthetic message, runs in the same execution instead
 * of the Session going idle.
 *
 * `background` lists work that is still running. When the Session's own shell or subagent finishes,
 * its notice wakes the Session and the hook runs again, so a plugin that waits for that work can
 * simply return. Work a descendant owns, such as a shell a subagent left running, wakes that
 * descendant instead, so it is listed for information only. Notices admitted with `resume: false`,
 * such as those recovered after a restart, wait for the next wake. Experimental.
 */
export interface SessionIdle {
  readonly sessionID: Session.ID
  readonly background: ReadonlyArray<SessionIdleBackground>
}

/**
 * Runs before each model step, ahead of the input that step delivers, and again right after a compaction inside a
 * step. Experimental.
 */
export interface SessionStep {
  readonly sessionID: Session.ID
  /** The first step since new input started work after the session went idle. */
  readonly first: boolean
  /**
   * Messages recorded in history before the step, sent to the model as user messages. They skip the inbox, so they
   * never wake the Session or count as a prompt. Hidden from transcripts unless they have a `description`.
   */
  readonly messages: Array<{ text: string; description?: string; metadata?: Record<string, unknown> }>
}
export interface SessionHooks {
  readonly fork: { readonly sessionID: Session.ID }
  readonly prompt: SessionPrompt
  readonly context: SessionContext
  readonly compaction: SessionCompaction
  readonly generate: SessionGenerate
  readonly title: SessionTitle
  readonly "experimental.model.resolve": SessionModelResolve
  readonly "model.request": SessionModelRequest
  readonly "http.request": SessionHttpRequest
  readonly "http.response": SessionHttpResponse
  readonly "experimental.ws.handshake": SessionWebSocketHandshake
  readonly "experimental.ws.send": SessionWebSocketSend
  readonly "experimental.ws.receive": SessionWebSocketReceive
  readonly retry: SessionRetry
  readonly "experimental.step": SessionStep
  readonly "experimental.idle": SessionIdle
}

export type SessionDomain = Pick<
  SessionApi<unknown>,
  | "list"
  | "create"
  | "get"
  | "remove"
  | "switchAgent"
  | "switchModel"
  | "prompt"
  | "generate"
  | "command"
  | "compact"
  | "synthetic"
  | "interrupt"
  | "update"
  | "move"
  | "context"
  | "form"
> &
  Pick<ExperimentalSessionApi<unknown>, "wait" | "instructions"> & {
    readonly hook: ModelHooks<SessionHooks>
    readonly tool: SessionToolApi
    readonly toolPart: SessionToolPartApi
  }

/** Compiled definition of a registered tool suitable for external runtimes. */
export interface SessionToolDefinition {
  readonly id: string
  readonly name: string
  readonly namespace?: string
  readonly description: string
  readonly inputSchema: Readonly<Record<string, unknown>>
}

/** Input to execute a registered tool inside a session's active step. */
export interface SessionToolExecuteInput {
  readonly sessionID: string
  readonly tool: string
  readonly input: unknown
  readonly callID?: string
}

/** Result returned from executing a registered tool during an active step. */
export type SessionToolExecuteResult =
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

/**
 * Failure of a session tool call before execution starts (for example,
 * `"SessionToolExecution.NoActiveStep"` when no model step is active, or
 * `"Session.NotFoundError"` when the session does not exist).
 * Failures during tool execution or permission checks resolve as
 * `{ status: "error", ... }` instead.
 */
export interface SessionToolError {
  readonly message: string
}

/**
 * Executes registered OpenCode tools inside a session's active model step and
 * exposes their compiled JSON Schema definitions to external runtimes.
 */
export interface SessionToolApi {
  readonly execute: (input: SessionToolExecuteInput) => Effect.Effect<SessionToolExecuteResult, SessionToolError>
  readonly definitions: () => Effect.Effect<ReadonlyArray<SessionToolDefinition>>
}

/** Starts a display-only tool part on the session's active model step. */
export interface SessionToolPartStart {
  readonly sessionID: Session.ID
  /** The caller's tool call id; becomes the tool part id and dedupe key. */
  readonly id: string
  /** Tool name shown by clients; unknown names render as a generic tool. */
  readonly name: string
  /** Tool arguments shown in the part. Values must be JSON. */
  readonly input?: Record<string, unknown>
}

/** Completes a display-only tool part started earlier with the same id. */
export interface SessionToolPartComplete {
  readonly sessionID: Session.ID
  readonly id: string
  /** Output text shown in the part; empty output is recorded as no output. */
  readonly output?: string
  /** Terminal metadata shown by clients. Values must be JSON. */
  readonly metadata?: Readonly<Record<string, unknown>>
}

/** Fails a display-only tool part started earlier with the same id. */
export interface SessionToolPartFail {
  readonly sessionID: Session.ID
  readonly id: string
  readonly message: string
}

/**
 * Failure of a tool-part call. `_tag` is `"SessionToolPart.NoActiveStep"`
 * when the session has no model step running, so there is no assistant message
 * to attach the part to; a tool part can only be published while a step is
 * writing its message.
 */
export interface SessionToolPartError {
  readonly message: string
}

/**
 * Publishes transcript-only tool parts for tools another channel executes.
 * Parts created here are displayed like any tool part but never sent back to
 * the model, and every method is idempotent per tool id: a repeated start
 * recognizes the open part and a terminal call after settlement is ignored.
 * Each method resolves whether the host applied the update.
 */
export interface SessionToolPartApi {
  readonly start: (input: SessionToolPartStart) => Effect.Effect<boolean, SessionToolPartError>
  readonly complete: (input: SessionToolPartComplete) => Effect.Effect<boolean, SessionToolPartError>
  readonly fail: (input: SessionToolPartFail) => Effect.Effect<boolean, SessionToolPartError>
}
