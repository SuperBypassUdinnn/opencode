import { describe, expect, test } from "bun:test"
import { ForkUpgradeError, resolveForkLatestVersion } from "./fork-updater"

describe("resolveForkLatestVersion", () => {
  test("reads version from web /releases/latest redirect without calling REST API", async () => {
    const calls: Array<{ url: string; method?: string; redirect?: RequestRedirect }> = []
    const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), method: init?.method, redirect: init?.redirect })
      return new Response(null, {
        status: 302,
        headers: { location: "https://github.com/example/opencode/releases/tag/v2.7.0-fork.4" },
      })
    }

    const version = await resolveForkLatestVersion({ repo: "example/opencode", fetchImpl })
    expect(version).toBe("2.7.0-fork.4")
    expect(calls).toEqual([
      { url: "https://github.com/example/opencode/releases/latest", method: "HEAD", redirect: "manual" },
    ])
  })

  test("falls back to REST API with ETag caching when web redirect is unavailable", async () => {
    const seenHeaders: Array<Record<string, string>> = []
    let step = 0
    const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      if (url.startsWith("https://github.com/")) {
        return new Response(null, { status: 302, headers: { location: "https://github.com/example/etag/releases" } })
      }
      seenHeaders.push((init?.headers ?? {}) as Record<string, string>)
      step += 1
      if (step === 1) {
        return new Response(JSON.stringify({ tag_name: "v2.7.0-fork.5", assets: [] }), {
          status: 200,
          headers: { etag: '"abc123"', "content-type": "application/json" },
        })
      }
      return new Response(null, { status: 304 })
    }

    expect(await resolveForkLatestVersion({ repo: "example/etag", fetchImpl })).toBe("2.7.0-fork.5")
    expect(await resolveForkLatestVersion({ repo: "example/etag", fetchImpl })).toBe("2.7.0-fork.5")
    expect(seenHeaders[0]?.["if-none-match"]).toBeUndefined()
    expect(seenHeaders[1]?.["if-none-match"]).toBe('"abc123"')
  })

  test("falls back to REST API when web lookup throws and surfaces HTTP errors", async () => {
    const fetchImpl = async (input: string | URL | Request) => {
      if (String(input).startsWith("https://github.com/")) throw new Error("network down")
      return new Response(null, { status: 403 })
    }

    await expect(resolveForkLatestVersion({ repo: "example/fail", fetchImpl })).rejects.toThrow(ForkUpgradeError)
  })
})
