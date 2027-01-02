import { describe, expect, test } from "bun:test"
import { $ } from "bun"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import {
  ForkUpgradeError,
  forkReleaseAssetUrl,
  installForkRelease,
  resolveForkLatestVersion,
} from "./fork-updater"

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

  test("surfaces rate-limit detail when REST API fallback returns HTTP 403 with remaining 0", async () => {
    const fetchImpl = async (input: string | URL | Request) => {
      if (String(input).startsWith("https://github.com/")) throw new Error("network down")
      return new Response(null, { status: 403, headers: { "x-ratelimit-remaining": "0" } })
    }

    await expect(resolveForkLatestVersion({ repo: "example/ratelimit", fetchImpl })).rejects.toThrow(
      /rate limit exceeded/i,
    )
  })
})

describe("installForkRelease", () => {
  test("builds deterministic GitHub Releases web download URLs", () => {
    expect(forkReleaseAssetUrl("example/opencode", "2.7.0-fork.6", "SHA256SUMS-linux")).toBe(
      "https://github.com/example/opencode/releases/download/v2.7.0-fork.6/SHA256SUMS-linux",
    )
    expect(forkReleaseAssetUrl("example/opencode", "v2.7.0-fork.6", "opencode-linux-x64.tar.gz")).toBe(
      "https://github.com/example/opencode/releases/download/v2.7.0-fork.6/opencode-linux-x64.tar.gz",
    )
  })

  test("downloads archive and SHA256SUMS directly from github.com without calling api.github.com", async () => {
    const work = await mkdtemp(path.join(tmpdir(), "fork-updater-test-"))
    try {
      const payloadDir = path.join(work, "payload")
      await $`mkdir -p ${payloadDir}`
      await writeFile(path.join(payloadDir, "opencode"), "#!/bin/sh\necho new-version\n")
      const archivePath = path.join(work, "opencode-linux-x64.tar.gz")
      await $`tar -czf ${archivePath} -C ${payloadDir} opencode`
      const archiveBytes = await Bun.file(archivePath).bytes()
      const digest = new Bun.CryptoHasher("sha256").update(archiveBytes).digest("hex")
      const sumsText = `${digest}  opencode-linux-x64.tar.gz\n`

      const target = path.join(work, "opencode")
      await writeFile(target, "#!/bin/sh\necho old-version\n")

      const calls: string[] = []
      const fetchImpl = async (input: string | URL | Request) => {
        const url = String(input)
        calls.push(url)
        if (url.endsWith("/SHA256SUMS-linux")) return new Response(sumsText, { status: 200 })
        if (url.endsWith("/opencode-linux-x64.tar.gz")) return new Response(archiveBytes, { status: 200 })
        return new Response(null, { status: 404 })
      }

      await installForkRelease("2.7.0-fork.6", {
        repo: "example/opencode",
        asset: "opencode-linux-x64.tar.gz",
        executable: target,
        fetchImpl,
      })

      expect(calls.sort()).toEqual([
        "https://github.com/example/opencode/releases/download/v2.7.0-fork.6/SHA256SUMS-linux",
        "https://github.com/example/opencode/releases/download/v2.7.0-fork.6/opencode-linux-x64.tar.gz",
      ])
      expect(calls.some((url) => url.includes("api.github.com"))).toBe(false)
      expect(await readFile(target, "utf8")).toBe("#!/bin/sh\necho new-version\n")
    } finally {
      await rm(work, { recursive: true, force: true })
    }
  })

  test("fails closed without overwriting executable when checksum mismatches", async () => {
    const work = await mkdtemp(path.join(tmpdir(), "fork-updater-badsum-"))
    try {
      const target = path.join(work, "opencode")
      await writeFile(target, "original-binary")

      const fetchImpl = async (input: string | URL | Request) => {
        const url = String(input)
        if (url.endsWith("/SHA256SUMS-linux")) return new Response(`${"0".repeat(64)}  opencode-linux-x64.tar.gz\n`)
        return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 })
      }

      await expect(
        installForkRelease("2.7.0-fork.6", {
          repo: "example/opencode",
          asset: "opencode-linux-x64.tar.gz",
          executable: target,
          fetchImpl,
        }),
      ).rejects.toThrow(/does not match its SHA256 checksum/i)

      expect(await readFile(target, "utf8")).toBe("original-binary")
    } finally {
      await rm(work, { recursive: true, force: true })
    }
  })

  test("reports missing archive asset cleanly on HTTP 404", async () => {
    const work = await mkdtemp(path.join(tmpdir(), "fork-updater-404-"))
    try {
      const target = path.join(work, "opencode")
      await writeFile(target, "original-binary")

      const fetchImpl = async (input: string | URL | Request) => {
        const url = String(input)
        if (url.endsWith("/SHA256SUMS-linux")) return new Response(`${"a".repeat(64)}  opencode-linux-x64.tar.gz\n`)
        return new Response(null, { status: 404 })
      }

      await expect(
        installForkRelease("2.7.0-fork.6", {
          repo: "example/opencode",
          asset: "opencode-linux-x64.tar.gz",
          executable: target,
          fetchImpl,
        }),
      ).rejects.toThrow(/has no opencode-linux-x64\.tar\.gz asset/i)
    } finally {
      await rm(work, { recursive: true, force: true })
    }
  })
})
