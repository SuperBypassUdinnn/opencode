import type {
  ExperimentalProviderSessionCacheState,
  ExperimentalProviderUiRegistration,
} from "@opencode/plugin/tui/context"
import { createSignal } from "solid-js"

type AuthEntry = NonNullable<ExperimentalProviderUiRegistration["auth"]>
type ModelPickerAction = NonNullable<ExperimentalProviderUiRegistration["modelPickerAction"]>
type ModelFilter = NonNullable<ExperimentalProviderUiRegistration["filterModel"]>
type SessionCreatedInput = Parameters<NonNullable<ExperimentalProviderUiRegistration["onSessionCreated"]>>[0]

type Entry = {
  readonly token: symbol
  readonly ownerID: string
  readonly registration: ExperimentalProviderUiRegistration
}

export function createProviderUiRegistry() {
  const [entries, setEntries] = createSignal<readonly Entry[]>([])

  const register = (ownerID: string, registration: ExperimentalProviderUiRegistration) => {
    const token = Symbol()
    setEntries((current) => [...current, { token, ownerID, registration }])
    let active = true
    return () => {
      if (!active) return
      active = false
      setEntries((current) => current.filter((entry) => entry.token !== token))
    }
  }

  const release = (ownerID: string) => {
    setEntries((current) => {
      const next = current.filter((entry) => entry.ownerID !== ownerID)
      return next.length === current.length ? current : next
    })
  }

  const authEntries = (): readonly AuthEntry[] =>
    entries()
      .map((entry) => entry.registration.auth)
      .filter((auth): auth is AuthEntry => auth !== undefined)

  const modelActionFor = (providerID: string): ModelPickerAction | undefined =>
    entries()
      .filter(
        (entry) => entry.registration.providerID === providerID && entry.registration.modelPickerAction !== undefined,
      )
      .at(-1)?.registration.modelPickerAction

  const modelFiltersFor = (providerID: string): readonly ModelFilter[] =>
    entries().flatMap((entry) =>
      entry.registration.providerID === providerID && entry.registration.filterModel !== undefined
        ? [entry.registration.filterModel]
        : [],
    )

  const runOnSessionCreated = async (input: SessionCreatedInput) => {
    const callbacks = entries().flatMap((entry) => {
      const hook = entry.registration.onSessionCreated
      return hook ? [hook] : []
    })
    for (const hook of callbacks) {
      await hook(input)
    }
  }

  const sessionCacheStateFor = (
    providerID: string | undefined,
    sessionID: string | undefined,
  ): ExperimentalProviderSessionCacheState | undefined => {
    if (!providerID || !sessionID) return undefined
    const getter = entries()
      .filter(
        (entry) => entry.registration.providerID === providerID && entry.registration.sessionCacheState !== undefined,
      )
      .at(-1)?.registration.sessionCacheState
    if (!getter) return undefined
    try {
      return getter(sessionID)
    } catch {
      // Fail open when a plugin cache-state reader throws.
      return undefined
    }
  }

  return {
    register,
    release,
    authEntries,
    modelActionFor,
    modelFiltersFor,
    runOnSessionCreated,
    sessionCacheStateFor,
  }
}

export interface ProviderAuthFeedbackColors<Color> {
  readonly success: Color
  readonly warning: Color
  readonly error: Color
}

export interface ProviderAuthOption<Color> {
  readonly title: string
  readonly value: string
  readonly searchText: string
  readonly category: string
  readonly footer?: string
  readonly footerColor?: Color
  readonly gutterColor?: Color
  readonly onSelect: () => void
}

export function mergeProviderAuthOptions<Standard extends { readonly value: string }, Color>(
  standard: readonly Standard[],
  entries: readonly AuthEntry[],
  colors: ProviderAuthFeedbackColors<Color>,
): (Standard | ProviderAuthOption<Color>)[] {
  const existing = new Set(standard.map((item) => item.value))
  const extra = entries
    .filter((entry) => !existing.has(entry.id))
    .map((entry): ProviderAuthOption<Color> => {
      const status = entry.status()
      const footerColor =
        status.attention === "error" ? colors.error : status.attention === "warning" ? colors.warning : undefined
      return {
        title: entry.name,
        value: entry.id,
        searchText: entry.searchText ?? entry.id,
        category: entry.category ?? "Services",
        footer: status.summary,
        footerColor,
        gutterColor: status.connected && !status.attention ? colors.success : undefined,
        onSelect: () => {
          void entry.run()
        },
      }
    })
  return [...standard, ...extra]
}

export const DEFAULT_PROVIDER_MODEL_ACTION_BIND = "ctrl+g"

export interface ResolvedProviderModelAction {
  readonly command: "model.dialog.provider_action"
  readonly title: string
  readonly bind: string
  readonly run: (input: { readonly providerID: string; readonly modelID: string }) => void | Promise<void>
}

export function providerModelAction(
  registry: Pick<ReturnType<typeof createProviderUiRegistry>, "modelActionFor">,
  providerID: string | undefined,
): ResolvedProviderModelAction | undefined {
  if (!providerID) return undefined
  const action = registry.modelActionFor(providerID)
  if (!action) return undefined
  return {
    command: "model.dialog.provider_action",
    title: action.title,
    bind: action.bind || DEFAULT_PROVIDER_MODEL_ACTION_BIND,
    run: (input) => action.run(input),
  }
}

export interface ProviderModelFilterInput {
  readonly providerID: string
  readonly modelID: string
  readonly sessionID?: string
}

export function isProviderModelAllowed(
  registry: Pick<ReturnType<typeof createProviderUiRegistry>, "modelFiltersFor">,
  input: ProviderModelFilterInput,
): boolean {
  const filters = registry.modelFiltersFor(input.providerID)
  if (filters.length === 0) return true
  for (const filter of filters) {
    try {
      if (!filter(input)) return false
    } catch {
      // Fail open when a plugin filter throws.
    }
  }
  return true
}

export const providerUiRegistry = createProviderUiRegistry()
