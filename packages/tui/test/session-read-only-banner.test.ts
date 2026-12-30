import { describe, expect, test } from "bun:test"
import { formatReadOnlySummary, isReadOnlySession } from "../src/routes/session/read-only-banner"

describe("isReadOnlySession", () => {
  test("returns false when metadata is absent", () => {
    expect(isReadOnlySession(undefined)).toBe(false)
    expect(isReadOnlySession({})).toBe(false)
  })

  test("returns true for readOnly flag", () => {
    expect(isReadOnlySession({ readOnly: true })).toBe(true)
    expect(isReadOnlySession({ readOnly: false })).toBe(false)
  })

  test("returns true for non-empty trimmed external source", () => {
    expect(isReadOnlySession({ external: "agy" })).toBe(true)
    expect(isReadOnlySession({ external: "  external-tool  " })).toBe(true)
  })

  test("returns false for empty or whitespace-only external source", () => {
    expect(isReadOnlySession({ external: "" })).toBe(false)
    expect(isReadOnlySession({ external: "   \t\n  " })).toBe(false)
  })

  test("returns false for normal subagent metadata without external or readOnly", () => {
    expect(isReadOnlySession({ source: "subagent" })).toBe(false)
    expect(isReadOnlySession({ source: "subagent", state: "running" })).toBe(false)
  })

  test("returns false when external is not a string", () => {
    expect(isReadOnlySession({ external: 123 })).toBe(false)
    expect(isReadOnlySession({ external: true })).toBe(false)
  })
})

describe("formatReadOnlySummary", () => {
  test("formats external source without state or parent hint", () => {
    expect(formatReadOnlySummary({ external: "agy" }, false)).toBe("Read-only external session (agy)")
  })

  test("formats generic read-only session without external source", () => {
    expect(formatReadOnlySummary({ readOnly: true }, false)).toBe("Read-only session")
    expect(formatReadOnlySummary(undefined, false)).toBe("Read-only session")
  })

  test("includes trimmed state when present", () => {
    expect(formatReadOnlySummary({ external: "agy", state: "running" }, false)).toBe(
      "Read-only external session (agy) · running",
    )
    expect(formatReadOnlySummary({ external: "agy", state: "  reporting  " }, false)).toBe(
      "Read-only external session (agy) · reporting",
    )
    expect(formatReadOnlySummary({ external: "agy", state: "completed" }, false)).toBe(
      "Read-only external session (agy) · completed",
    )
  })

  test("ignores empty or non-string state", () => {
    expect(formatReadOnlySummary({ external: "agy", state: "   " }, false)).toBe("Read-only external session (agy)")
    expect(formatReadOnlySummary({ external: "agy", state: 42 }, false)).toBe("Read-only external session (agy)")
  })

  test("includes parent-return hint only when hasParent is true", () => {
    expect(formatReadOnlySummary({ external: "agy", state: "running" }, true)).toBe(
      "Read-only external session (agy) · running · press up to return to parent",
    )
    expect(formatReadOnlySummary({ readOnly: true }, true)).toBe(
      "Read-only session · press up to return to parent",
    )
    expect(formatReadOnlySummary({ external: "agy", state: "completed" }, false)).toBe(
      "Read-only external session (agy) · completed",
    )
  })
})
