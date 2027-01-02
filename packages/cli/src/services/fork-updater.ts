import { Effect } from "effect"
import { $ } from "bun"
import { chmod, mkdtemp, realpath, rename, rm } from "node:fs/promises"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { OPENCODE_FORK_RELEASES_REPO } from "../version"

// Fork releases live only on this repository's GitHub Releases (v<upstream>-fork.<n> tags with
// opencode-linux-* archives and a SHA256SUMS-linux asset). The repo name is embedded at build
// time by fork-release.yml; upstream builds leave it empty and never take this module's paths.

export class ForkUpgradeError extends Error {
  readonly title: string
  readonly detail: string
  readonly retry: string

  constructor(input: { readonly title: string; readonly detail: string; readonly retry: string }) {
    super(input.detail)
    this.name = "ForkUpgradeError"
    this.title = input.title
    this.detail = input.detail
    this.retry = input.retry
  }
}

const failure = (detail: string, retry = "Check your network, then run opencode upgrade again.") =>
  new ForkUpgradeError({ title: "Could not update OpenCode from the fork release", detail, retry })

const mapCause = (cause: unknown) =>
  cause instanceof ForkUpgradeError ? cause : failure(cause instanceof Error ? cause.message : String(cause))

const headers = { accept: "application/vnd.github+json", "user-agent": "opencode-fork-updater" }

interface Release {
  readonly tag_name: string
}

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

interface LatestReleaseCacheEntry {
  readonly etag: string
  readonly version: string
}

const latestReleaseCache = new Map<string, LatestReleaseCacheEntry>()

export function forkReleaseAssetUrl(repo: string, version: string, asset: string): string {
  const tag = version.startsWith("v") ? version : `v${version}`
  return `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(asset)}`
}

function versionFromReleaseLocation(location: string | null, repo: string): string | undefined {
  if (!location) return undefined
  let parsed: URL
  try {
    parsed = new URL(location, `https://github.com/${repo}/releases/latest`)
  } catch {
    return undefined
  }
  const prefix = `/${repo}/releases/tag/`.toLowerCase()
  if (!parsed.pathname.toLowerCase().startsWith(prefix)) return undefined
  const rawTag = parsed.pathname.slice(prefix.length).split("/")[0]
  if (!rawTag) return undefined
  try {
    return decodeURIComponent(rawTag).replace(/^v/, "")
  } catch {
    return undefined
  }
}

export async function resolveForkLatestVersion(
  options: { readonly repo?: string; readonly fetchImpl?: FetchLike } = {},
): Promise<string> {
  const repo = options.repo ?? OPENCODE_FORK_RELEASES_REPO
  const fetchImpl = options.fetchImpl ?? fetch

  // Prefer the web /releases/latest redirect so periodic 10-minute checks avoid
  // GitHub's 60 req/hr unauthenticated REST API rate limit.
  try {
    const response = await fetchImpl(`https://github.com/${repo}/releases/latest`, {
      method: "HEAD",
      redirect: "manual",
      headers: { "user-agent": "opencode-fork-updater" },
    })
    if (response.status >= 300 && response.status < 400) {
      const version = versionFromReleaseLocation(response.headers.get("location"), repo)
      if (version) return version
    }
  } catch {
    // Fall through to the REST lookup with ETag caching below.
  }

  const cached = latestReleaseCache.get(repo)
  const response = await fetchImpl(`https://api.github.com/repos/${repo}/releases/latest`, {
    headers: cached ? { ...headers, "if-none-match": cached.etag } : headers,
  })
  if (response.status === 304 && cached) return cached.version
  if (response.status === 404)
    throw failure(
      `No fork release was found in ${repo} (/releases/latest).`,
      "Publish a fork release first, then run opencode upgrade again.",
    )
  if ((response.status === 403 || response.status === 429) && response.headers.get("x-ratelimit-remaining") === "0")
    throw failure(
      `GitHub API rate limit exceeded while checking for fork updates (HTTP ${response.status}).`,
      "Wait a few minutes for the rate limit to reset, then run opencode upgrade again.",
    )
  if (!response.ok) throw failure(`The GitHub release lookup returned HTTP ${response.status}.`)
  const data = (await response.json()) as Release
  const version = data.tag_name.replace(/^v/, "")
  const etag = response.headers.get("etag")
  if (etag) latestReleaseCache.set(repo, { etag, version })
  return version
}

/** The fork release version (without the leading "v") of the repository's latest release. */
export const forkLatestVersion = () =>
  Effect.tryPromise({
    try: () => resolveForkLatestVersion(),
    catch: mapCause,
  })

// The archives follow packages/cli/script/build.ts target naming: opencode-linux-<arch>[-baseline][-musl].tar.gz.
function assetName() {
  if (process.platform !== "linux")
    throw failure(
      `Fork releases ship Linux archives only, and this copy runs on ${process.platform}.`,
      "Download the release manually from the fork's GitHub Releases.",
    )
  if (process.arch !== "x64" && process.arch !== "arm64")
    throw failure(`Fork releases ship x64 and arm64 archives only, and this copy runs on ${process.arch}.`)
  const musl = existsSync("/lib/ld-musl-x86_64.so.1") || existsSync("/lib/ld-musl-aarch64.so.1")
  const baseline = process.arch === "x64" && !hasAvx2()
  return `opencode-linux-${process.arch}${baseline ? "-baseline" : ""}${musl ? "-musl" : ""}.tar.gz`
}

function hasAvx2() {
  try {
    return /^\s*(?:flags|Features)\s*:.*\savx2(?:\s|$)/m.test(readFileSync("/proc/cpuinfo", "utf8"))
  } catch {
    // Assume a modern x64 CPU when the CPU capability cannot be read; the avx2 build is the default upstream ships.
    return true
  }
}

function checksumOf(sums: ArrayBuffer, name: string) {
  const line = new TextDecoder()
    .decode(sums)
    .split("\n")
    .find((entry) => entry.trimEnd().endsWith(name))
  const expected = line?.trim().split(/\s+/)[0]
  if (!expected || !/^[0-9a-f]{64}$/.test(expected))
    throw failure(`SHA256SUMS-linux has no usable entry for ${name}.`)
  return expected
}

async function download(
  url: string,
  fetchImpl: FetchLike,
  notFound?: { readonly detail: string; readonly retry: string },
): Promise<ArrayBuffer> {
  const response = await fetchImpl(url, { headers: { "user-agent": "opencode-fork-updater" } })
  if (response.status === 404 && notFound) throw failure(notFound.detail, notFound.retry)
  if (!response.ok) throw failure(`The download of a release asset returned HTTP ${response.status}.`)
  return response.arrayBuffer()
}

export interface InstallForkReleaseOptions {
  readonly repo?: string
  readonly fetchImpl?: FetchLike
  readonly asset?: string
  readonly executable?: string
}

/** Downloads the release archive directly from GitHub Releases web URLs (avoiding REST API rate limits), verifies it against SHA256SUMS-linux, and replaces the target binary atomically. */
export async function installForkRelease(
  version: string,
  options: InstallForkReleaseOptions = {},
): Promise<void> {
  const repo = options.repo ?? OPENCODE_FORK_RELEASES_REPO
  const fetchImpl = options.fetchImpl ?? fetch
  const normalized = version.trim().replace(/^v/, "")
  const tag = `v${normalized}`
  const executable = options.executable ?? (await realpath(process.execPath).catch(() => process.execPath))
  // Stage the download beside the executable so the final rename cannot cross filesystems.
  const staging = await mkdtemp(path.join(path.dirname(executable), ".opencode-update-"))
  try {
    const name = options.asset ?? assetName()
    const sumsUrl = forkReleaseAssetUrl(repo, normalized, "SHA256SUMS-linux")
    const assetUrl = forkReleaseAssetUrl(repo, normalized, name)

    const [expected, archive] = await Promise.all([
      download(sumsUrl, fetchImpl, {
        detail: `Release ${tag} in ${repo} has no SHA256SUMS-linux asset to verify against.`,
        retry: `Check that release ${tag} exists with a SHA256SUMS-linux asset, then run opencode upgrade again.`,
      }).then((sums) => checksumOf(sums, name)),
      (async () => {
        const file = path.join(staging, name)
        const bytes = await download(assetUrl, fetchImpl, {
          detail: `Release ${tag} has no ${name} asset.`,
          retry: "Pick the archive for your platform from the release page, then run opencode upgrade again.",
        })
        await Bun.write(file, bytes)
        const hasher = new Bun.CryptoHasher("sha256")
        hasher.update(await Bun.file(file).bytes())
        return { file, digest: hasher.digest("hex") }
      })(),
    ])
    if (archive.digest !== expected)
      throw failure(
        `The downloaded ${name} does not match its SHA256 checksum.`,
        "Run opencode upgrade again; if it keeps failing, the release assets may be corrupt.",
      )

    await $`tar -xzf ${archive.file} -C ${staging}`
    const binary = path.join(staging, "opencode")
    await chmod(binary, 0o755)
    await rename(binary, executable)
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => {})
  }
}

/** Downloads the release archive, verifies it against SHA256SUMS-linux, and replaces the running binary. */
export const forkInstall = (version: string) =>
  Effect.tryPromise({
    try: () => installForkRelease(version),
    catch: mapCause,
  })
