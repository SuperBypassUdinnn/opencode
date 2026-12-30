export function isReadOnlyMetadata(
  metadata: Readonly<Record<string, unknown>> | undefined,
): boolean {
  if (!metadata) return false
  if (metadata.readOnly === true) return true
  return typeof metadata.external === "string" && metadata.external.trim().length > 0
}

export function externalSource(
  metadata: Readonly<Record<string, unknown>> | undefined,
): string | undefined {
  const value = metadata?.external
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}
