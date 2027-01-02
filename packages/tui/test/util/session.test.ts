import type { JobInfo, SessionMessageAssistant, SessionMessageInfo } from "@opencode/client"
import { describe, expect, test } from "bun:test"
import {
  contextUsage,
  formatContextCacheLabel,
  jobLabel,
  jobProgress,
  listedJobs,
  sessionFamily,
  ownedJobs,
  scriptLabel,
} from "../../src/util/session"

describe("util.session", () => {
  test("flattens nested subagents from any session in the family", () => {
    const sessions = [
      { id: "root" },
      { id: "child-a", parentID: "root" },
      { id: "grandchild-a", parentID: "child-a" },
      { id: "great-grandchild-a", parentID: "grandchild-a" },
      { id: "grandchild-a2", parentID: "child-a" },
      { id: "child-b", parentID: "root" },
      { id: "grandchild-b", parentID: "child-b" },
    ]

    expect(sessionFamily(sessions, "great-grandchild-a")).toEqual([
      { session: sessions[1], prefix: "" },
      { session: sessions[2], prefix: "├─ " },
      { session: sessions[3], prefix: "│  └─ " },
      { session: sessions[4], prefix: "└─ " },
      { session: sessions[5], prefix: "" },
      { session: sessions[6], prefix: "└─ " },
    ])
  })
})

test("ownedJobs follows a subagent job to its child when the child's parent is not loaded", () => {
  const parents: Record<string, string> = { child: "session" }
  const jobs: JobInfo[] = [
    { kind: "codemode", id: "cm_grandchild", sessionID: "grandchild", status: "running", time: { started: 1 } },
    {
      kind: "subagent",
      id: "sub_nested",
      sessionID: "child",
      childSessionID: "grandchild",
      agent: "general",
      description: "Nested",
      status: "running",
      time: { started: 1 },
    },
  ]
  expect(ownedJobs(jobs, "child", (id) => parents[id]).map((job) => job.id)).toEqual(["sub_nested"])
  expect(ownedJobs(jobs, "session", (id) => parents[id]).map((job) => job.id)).toEqual(["sub_nested"])
  expect(ownedJobs(jobs, "grandchild", (id) => parents[id]).map((job) => job.id)).toEqual([
    "cm_grandchild",
    "sub_nested",
  ])
})

test("scriptLabel names a script by its first line of code, then its title", () => {
  const job: JobInfo = { kind: "codemode", id: "cm_1", sessionID: "session", status: "running", time: { started: 1 } }
  const messages = [
    {
      id: "msg",
      type: "assistant",
      content: [
        {
          type: "tool",
          id: "part",
          name: "execute",
          state: { status: "completed", input: { code: "\n  // Build both\nawait 1" }, metadata: { jobID: "cm_1" } },
        },
      ],
    },
  ] as unknown as SessionMessageInfo[]
  expect(scriptLabel(messages, job)).toBe("// Build both")
  expect(scriptLabel([], { ...job, title: "Build" })).toBe("Build")
  expect(scriptLabel([], job)).toBe("Script")
})

test("listedJobs keeps the session's own scripts, images and videos", () => {
  const jobs: JobInfo[] = [
    { kind: "codemode", id: "cm_own", sessionID: "session", status: "running", time: { started: 1 } },
    { kind: "codemode", id: "cm_child", sessionID: "child", status: "running", time: { started: 1 } },
    {
      kind: "image",
      id: "image_own",
      sessionID: "session",
      status: "running",
      time: { started: 2 },
      path: "/work/hero",
      model: "opencode/painter",
    },
    { kind: "video", id: "video_own", sessionID: "session", status: "running", time: { started: 3 }, path: "clip.mp4" },
    { kind: "video", id: "video_child", sessionID: "child", status: "running", time: { started: 3 }, path: "b.mp4" },
    {
      kind: "shell",
      id: "sh_own",
      sessionID: "session",
      status: "running",
      time: { started: 4 },
      shellID: "sh",
      command: "bun dev",
    },
  ]
  expect(listedJobs(jobs, "session").map((job) => job.id)).toEqual(["cm_own", "image_own", "video_own"])
})

test("jobLabel names a job's kind, its output file and the model it has", () => {
  const base = { sessionID: "session", status: "running", time: { started: 1 } } as const
  expect(
    jobLabel([], { ...base, kind: "image", id: "image_1", path: "/work/out/hero", model: "opencode/painter" }),
  ).toEqual({
    kind: "Image",
    title: "hero",
    detail: "opencode/painter",
  })
  expect(jobLabel([], { ...base, kind: "video", id: "video_1", path: "C:\\work\\out\\clip.mp4" })).toEqual({
    kind: "Video",
    title: "clip.mp4",
  })
  expect(jobLabel([], { ...base, kind: "codemode", id: "cm_1", title: "Build" })).toEqual({
    kind: "Script",
    title: "Build",
  })
})

test("jobProgress shows the share done, else the step the job names", () => {
  expect(jobProgress(undefined)).toBeUndefined()
  expect(jobProgress({})).toBeUndefined()
  expect(jobProgress({ progress: 0.42, message: "Rendering" })).toBe("42%")
  expect(jobProgress({ progress: 3, total: 12 })).toBe("25%")
  expect(jobProgress({ progress: 7, total: 5 })).toBe("100%")
  expect(jobProgress({ message: "Rendering", phase: "render" })).toBe("Rendering")
  expect(jobProgress({ phase: "finalizing" })).toBe("finalizing")
})

test("contextUsage preserves previous cache hit as stale on running steps without cache counts", () => {
  const previous: SessionMessageAssistant = {
    id: "msg_prev",
    type: "assistant",
    agent: "build",
    model: { providerID: "antigravity-acp", id: "gemini-4-neon" },
    content: [],
    time: { created: 1, completed: 2 },
    tokens: { input: 10_000, output: 100, reasoning: 0, cache: { read: 190_000, write: 0 } },
  }
  const running: SessionMessageAssistant = {
    id: "msg_running",
    type: "assistant",
    agent: "build",
    model: { providerID: "antigravity-acp", id: "gemini-4-neon" },
    content: [],
    time: { created: 3 },
    tokens: { input: 240_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  }

  expect(contextUsage([previous, running], undefined)).toEqual({
    tokens: 240_000,
    percent: undefined,
    promptTokens: 240_000,
    cacheRead: 0,
    cacheHitPercent: 95,
    cacheStale: true,
    coldStart: false,
  })

  // Without prior completed usage in the same compaction epoch, keep cache hidden and avoid false cold-start.
  expect(contextUsage([running], undefined)).toEqual({
    tokens: 240_000,
    percent: undefined,
    promptTokens: 240_000,
    cacheRead: 0,
    cacheHitPercent: undefined,
    cacheStale: false,
    coldStart: false,
  })

  const afterCompaction: SessionMessageInfo[] = [
    previous,
    {
      id: "msg_cmp",
      type: "compaction",
      status: "completed",
      reason: "auto",
      summary: "summary",
      time: { created: 2 },
    } as SessionMessageInfo,
    running,
  ]
  expect(contextUsage(afterCompaction, undefined)).toMatchObject({
    cacheHitPercent: undefined,
    cacheStale: false,
    coldStart: false,
  })

  // Respect revert boundary when resolving the previous completed cache hit.
  const reverted: SessionMessageInfo[] = [
    previous,
    running,
    {
      ...previous,
      id: "msg_boundary",
      time: { created: 4, completed: 5 },
      tokens: { input: 50_000, output: 100, reasoning: 0, cache: { read: 50_000, write: 0 } },
    },
  ]
  expect(contextUsage(reverted, undefined, "msg_boundary")).toMatchObject({
    cacheHitPercent: 95,
    cacheStale: true,
    coldStart: false,
  })

  // Once settled, cache metrics and cold-start detection apply normally.
  const settled: SessionMessageAssistant = {
    ...running,
    time: { created: 3, completed: 4 },
    tokens: { input: 12_000, output: 200, reasoning: 50, cache: { read: 228_000, write: 0 } },
  }
  expect(contextUsage([previous, settled], undefined)).toMatchObject({
    tokens: 240_250,
    cacheRead: 228_000,
    cacheHitPercent: 95,
    cacheStale: false,
    coldStart: false,
  })
})

test("contextUsage preserves cold-start detection when message time is omitted", () => {
  const withoutTime = {
    id: "msg_legacy",
    type: "assistant",
    agent: "build",
    model: { providerID: "opencode", id: "deepseek-v4.1-flash" },
    content: [],
    tokens: { input: 5_000, output: 50, reasoning: 0, cache: { read: 0, write: 0 } },
  } as unknown as SessionMessageAssistant

  expect(
    contextUsage([withoutTime], [
      {
        providerID: "opencode",
        id: "deepseek-v4.1-flash",
        limit: { context: 128_000 },
        cost: [{ input: 0.12, output: 0.48, cache: { read: 0.0024, write: 0 } }],
      } as never,
    ]),
  ).toMatchObject({
    tokens: 5_050,
    cacheHitPercent: 0,
    coldStart: true,
  })
})

test("contextUsage and formatContextCacheLabel follow cold/prev/coldStart precedence", () => {
  const settled: SessionMessageAssistant = {
    id: "m1",
    type: "assistant",
    agent: "build",
    model: { providerID: "test-provider", id: "test-model" },
    content: [],
    time: { created: 1, completed: 2 },
    tokens: { input: 6_000, output: 50, reasoning: 0, cache: { read: 94_000, write: 0 } },
  } as unknown as SessionMessageAssistant

  const coldUsage = contextUsage([settled], undefined, undefined, {
    sessionID: "ses_1",
    getSessionCacheState: (providerID, sessionID) =>
      providerID === "test-provider" && sessionID === "ses_1"
        ? { state: "cold", reason: "ttl" }
        : undefined,
  })
  expect(coldUsage?.cacheHitPercent).toBe(94)
  expect(formatContextCacheLabel(coldUsage!, "sidebar")).toBe("94% cached (cold · ttl)")
  expect(formatContextCacheLabel(coldUsage!, "footer")).toBe("94% cache (cold)")

  // Running turn without cache counters keeps (prev) above cold.
  const running: SessionMessageAssistant = {
    ...settled,
    id: "m2",
    time: { created: 3 },
    tokens: { input: 100_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  } as unknown as SessionMessageAssistant
  const runningUsage = contextUsage([settled, running], undefined, undefined, {
    sessionID: "ses_1",
    getSessionCacheState: () => ({ state: "cold", reason: "idle" }),
  })
  expect(formatContextCacheLabel(runningUsage!, "sidebar")).toBe("94% cached (prev)")
  expect(formatContextCacheLabel(runningUsage!, "footer")).toBe("94% cache (prev)")

  // Cold start (0% last completed turn) stays dominant.
  expect(
    formatContextCacheLabel(
      { cacheHitPercent: 0, coldStart: true, cacheStale: false, cacheState: { state: "cold", reason: "account" } },
      "sidebar",
    ),
  ).toBe("cold start · 0% cached")
  expect(
    formatContextCacheLabel(
      { cacheHitPercent: 0, coldStart: true, cacheStale: false, cacheState: { state: "cold", reason: "account" } },
      "footer",
    ),
  ).toBeUndefined()

  // Warm / unknown / cold without reason.
  expect(
    formatContextCacheLabel({ cacheHitPercent: 94, coldStart: false, cacheStale: false, cacheState: { state: "warm" } }, "sidebar"),
  ).toBe("94% cached")
  expect(
    formatContextCacheLabel({ cacheHitPercent: 94, coldStart: false, cacheStale: false, cacheState: { state: "cold" } }, "sidebar"),
  ).toBe("94% cached (cold)")
  expect(
    formatContextCacheLabel({ cacheHitPercent: 94, coldStart: false, cacheStale: false, cacheState: { state: "unknown" } }, "footer"),
  ).toBe("94% cache")
})
