# C11: sidebar preserves the last completed cache state while a running reply has no cache counters

**TypeScript.** `contextUsage` in `packages/tui/src/util/session.ts` treats a running assistant message with
`cache.read <= 0` and `cache.write <= 0` as unsupported and returns `cacheHitPercent: undefined` and
`coldStart: false`. The sidebar and footer cache line is hidden until that message completes with final usage
(`packages/tui/test/util/session.test.ts`).

**Rust.** `usage` in `packages/cli-rs/crates/tui/src/plugins/sidebar_context.rs` keeps the cache line visible for a
running message with zero cache counters by preserving the most recent completed assistant reply's cache state
within the same compaction epoch, before any revert boundary. That completed reply can be a live cache hit or a
cold start (`0% cached` / `cold start · 0% cached`). A running message with its own cache counters still uses its
live ratio, and no prior completed reply in the epoch keeps the line hidden.

**Reason.** Agents such as `opencode-antigravity-acp` stream progressive `usage_update` frames that carry occupancy
only and omit cache counters until the final frame. Showing `0% cached` or dropping the cache line mid-turn makes
the sidebar flicker between cached and uncached states. The Rust sidebar keeps the last completed state until the
running message reports final counters; the TypeScript client has not been changed yet.
