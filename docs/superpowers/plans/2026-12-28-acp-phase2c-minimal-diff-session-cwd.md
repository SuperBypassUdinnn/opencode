# Plan: Phase 2c — minimal edit diffs and per-session agy workdir

**Goal:** close the two P-20261228-01 gaps: edit cards show minimal hunks with true counts, and agy operates in the OpenCode session's project directory.
**Tech Stack:** TypeScript (plugin repo, vitest, no-semicolons/double-quote convention), in-repo LCS line diff (no external library), per-session `session/new` cwd.

## Tasks

1. **Minimal diff** (`tool-display.ts`): LCS dynamic programming over `oldText`/`newText` lines; group op-codes into unified hunks with at most three context lines; emit `@@ -l,s +l,s @@` headers with true counts; added file `@@ -0,0 +1,N @@`, deleted file `@@ -1,N +0,0 @@`; identical texts → no metadata; either side over 2000 lines → Phase 2b whole-file single hunk fallback. Rework the whole-file hunk assertions in `tool-display.test.ts`.
2. **Per-session cwd** (`transport.ts`, `runtime.ts`, `v2.ts`): `AcpTransportConfig.cwdForSession?(sessionID)` resolved in the fetch despatch; `startTurn` input carries `cwd?`; runtime session establishment (fresh/fork/restore paths) uses `input.cwd ?? this.cwd` for `session/new`/`forkSession`; child spawn cwd unchanged; `v2.ts` resolves via the host session surface (feature-detect, fail-open).
3. **Docs**: ARCHITECTURE.md section 8 (minimal hunks + per-session cwd) in the same commit (repo doc-drift gate).
4. **Verification**: unit tests per task; full pipeline; live tool-parts harness re-run; owner-run live acceptance per spec 8.3.

**Commit gates:** spec committed on approval (done, `3da18b3ad6`); this plan committed before the first task; implementation on a plugin branch with PR review.
