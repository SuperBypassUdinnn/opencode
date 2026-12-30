import { createMemo, Show } from "solid-js"
import { useTheme } from "../../context/theme"
import { Keymap } from "../../context/keymap"
import { SplitBorder } from "../../ui/border"

function externalSource(metadata: Readonly<Record<string, unknown>> | undefined): string | undefined {
  const value = metadata?.external
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function readOnlyState(metadata: Readonly<Record<string, unknown>> | undefined): string | undefined {
  const value = metadata?.state
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function readOnlyTitle(metadata: Readonly<Record<string, unknown>> | undefined): string {
  const source = externalSource(metadata)
  return source ? `Read-only external session (${source})` : "Read-only session"
}

function parentHint(hasParent: boolean, shortcut?: string): string | undefined {
  if (!hasParent) return undefined
  const label = shortcut?.trim()
  return label ? `press ${label} to return to parent` : "return to parent"
}

export function isReadOnlySession(metadata: Readonly<Record<string, unknown>> | undefined): boolean {
  if (!metadata) return false
  if (metadata.readOnly === true) return true
  return externalSource(metadata) !== undefined
}

export function formatReadOnlySummary(
  metadata: Readonly<Record<string, unknown>> | undefined,
  hasParent: boolean,
): string {
  const parts = [readOnlyTitle(metadata)]
  const state = readOnlyState(metadata)
  if (state) parts.push(state)
  const hint = parentHint(hasParent, "up")
  if (hint) parts.push(hint)
  return parts.join(" · ")
}

export function ReadOnlySessionBanner(props: {
  metadata: Readonly<Record<string, unknown>> | undefined
  hasParent: boolean
}) {
  const theme = useTheme()
  const parentShortcut = Keymap.useShortcut("session.parent")
  const title = createMemo(() => readOnlyTitle(props.metadata))
  const state = createMemo(() => readOnlyState(props.metadata))
  const hint = createMemo(() => parentHint(props.hasParent, parentShortcut()))

  return (
    <box
      flexShrink={0}
      {...SplitBorder}
      border={["left"]}
      borderColor={theme.border.base}
      backgroundColor={theme.background.raised.base}
      paddingLeft={2}
      paddingRight={2}
      paddingTop={1}
      paddingBottom={1}
    >
      <text fg={theme.text.muted} wrapMode="word">
        <span style={{ fg: theme.text.base }}>{title()}</span>
        <Show when={state()}>{(value) => <> · {value()}</>}</Show>
        <Show when={hint()}>{(value) => <> · {value()}</>}</Show>
      </text>
    </box>
  )
}
