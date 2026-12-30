import type { ExperimentalProviderUiRegistration } from "@opencode/plugin/tui/context"
import { createSignal } from "solid-js"

type AuthEntry = NonNullable<ExperimentalProviderUiRegistration["auth"]>
type ModelPickerAction = NonNullable<ExperimentalProviderUiRegistration["modelPickerAction"]>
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

  const runOnSessionCreated = async (input: SessionCreatedInput) => {
    const callbacks = entries().flatMap((entry) => {
      const hook = entry.registration.onSessionCreated
      return hook ? [hook] : []
    })
    for (const hook of callbacks) {
      await hook(input)
    }
  }

  return {
    register,
    release,
    authEntries,
    modelActionFor,
    runOnSessionCreated,
  }
}

export const providerUiRegistry = createProviderUiRegistry()
