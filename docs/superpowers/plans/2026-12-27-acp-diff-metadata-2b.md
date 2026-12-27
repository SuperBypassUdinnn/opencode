# ACP Diff Metadata 2b — Plugin Edit-Family Diffs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Carry agy's ACP diff content blocks into `toolPart.complete()` metadata so the existing TUI edit card renders its split/unified diff view, with nothing fabricated when agy sends no diff.

**Architecture:** Extend the observation content model with ACP diff blocks (`{ type: "diff", path, oldText?, newText? }`), pass them through the synthesizer's tool-call reflection, and build the exact `metadata.files[]` shape the TUI's `parseApplyPatchFiles` consumes (`{ type, relativePath, filePath, patch, additions, deletions }`). The gateway attaches the metadata only for edit-family (`diff: true`) completed calls; the narration fallback is untouched.

**Tech Stack:** TypeScript (plugin repo, vitest, no-semicolons/double-quote convention), unified-diff text construction (whole-file single hunk, no diff library).

**Spec:** `docs/superpowers/specs/2026-12-27-acp-display-surfaces-fork-design.md` section 5 (this plan implements 5.1-5.3; live acceptance per 5.3). Repository for all work: `opencode-antigravity-acp`. Prerequisite for live verification only: fork Phase 2a (`session.toolPart`) landed; unit tests run against a mocked `AcpToolPartAPI` and do not need it.

## Global Constraints

- Work happens in `~/.clone/Github/SuperBypassUdinnn/opencode-antigravity-acp` on branch `feat/acp-diff-metadata` based on `main` (post-#52, `420de7ae` or later); Conventional Commits (`feat(acp): ...`); push/PR/merge only on owner instruction.
- No fabrication: no diff block from agy means `complete()` without `metadata`; the generic tool card shows.
- Narration fallback unchanged: any host refusal/failure still resolves `false` and the synthesizer keeps F-004 narration for that call (byte-compatible on hosts without the API).
- Repo standards: no semicolons, double quotes, relative imports without extensions, `import type` for types, defensive try/catch with graceful degradation, never swallow errors silently, deterministic isolated tests asserting observable behavior.
- Pre-commit gate: `python3 scripts/verify_pipeline.py` must PASS before commit (fast mode in the hook; full run before the final commit of the series).
- Tests run via `test-gate -- ./node_modules/.bin/vitest run <file>` from the plugin repo root.

## Review Focus

1. **Diff block with no path** — agy sends `oldText`/`newText` without a `path` and the raw input has no usable path either: the call must complete WITHOUT metadata (generic card), never invent a filename; pinned in Task 2's test.
2. **Added file vs modified file** — `oldText` absent means an added-file patch (`--- /dev/null`, hunk `@@ -0,0 +1,N @@`, `type: "add"`); present means update; wrong hunk headers make `PatchDiff` render garbage; pinned in Task 2's tests.
3. **Non-edit tool with diff-looking content** — `diff: false` tools must never attach diff metadata even if a `diff` block appears; pinned in Task 3's test.
4. **Additions/deletions mismatch** — counts must match the patch body exactly (hunk header arithmetic) or the TUI's summary line lies; pinned by Task 2's count assertions.
5. **Metadata on a refused reflection** — when the host refuses (`false`), the synthesizer must still narrate the call including its diff text; pinned by the existing fallback tests remaining green in Task 3.

## File Structure

- Modify `src/plugin/acp/ports.ts:103` — `AcpToolCallObservation.content` chunk gains `path?: string; oldText?: string; newText?: string`.
- Modify `src/plugin/acp/synthesizer.ts` (tool-call `contentChunks` mapping, ~line 236-245) — pass the diff fields through for `type === "diff"` chunks.
- Modify `src/plugin/acp/tool-display.ts` — new exported `buildDiffMetadata(observation): ToolDiffMetadata | undefined` plus the `ToolDiffMetadata` type.
- Modify `src/plugin/acp/host/opencode-tool-part-gateway.ts` — completed edit-family calls attach `metadata` on `complete()`.
- Test `src/plugin/acp/tool-display.test.ts` (extend) — patch construction.
- Test `src/plugin/acp/host/opencode-tool-part-gateway.test.ts` (extend) — metadata wiring.
- Modify `docs/ARCHITECTURE.md`, `docs/ACP-AGENTS-OVERLAY.md` — document the diff metadata path (keeps the doc drift gate green).

### Task 1: Content model + synthesizer passthrough

**Files:**
- Modify: `src/plugin/acp/ports.ts` (chunk type)
- Modify: `src/plugin/acp/synthesizer.ts` (`contentChunks`)
- Test: `src/plugin/acp/synthesizer.test.ts` (extend)

**Interfaces:**
- Consumes: existing `AcpToolCallObservation` / synthesizer `tool_call` handling.
- Produces (exact): content chunk type `Array<{ type?: string; text?: string; path?: string; oldText?: string; newText?: string }>`; synthesizer observations of a `tool_call` whose content contains `{ type: "diff", path, oldText, newText }` deliver the same fields to the gateway.

- [ ] **Step 1: Write the failing test** — in `synthesizer.test.ts`, feed a `tool_call` update whose `content` array contains a `{ type: "diff", path: "src/a.ts", oldText: "old\n", newText: "new\n" }` chunk to a gateway stub; assert the stub's observation content includes the chunk with `path`, `oldText`, `newText` intact (the existing `{ type, text }` mapping drops them today).

- [ ] **Step 2: Run to verify it fails** — `test-gate -- ./node_modules/.bin/vitest run src/plugin/acp/synthesizer.test.ts`; expected FAIL (fields dropped).

- [ ] **Step 3: Implement** — widen the chunk type in `ports.ts`; in the synthesizer's `contentChunks` mapping, spread `path`/`oldText`/`newText` when present on the source chunk.

- [ ] **Step 4: Run to verify it passes** — same command; expected PASS (all existing tests green).

- [ ] **Step 5: Commit** — `feat(acp): carry agy diff content blocks on tool observations`

### Task 2: Patch builder in tool-display

**Files:**
- Modify: `src/plugin/acp/tool-display.ts`
- Test: `src/plugin/acp/tool-display.test.ts` (extend)

**Interfaces:**
- Consumes: Task 1's chunk fields; `mapToolForDisplay(...).diff`.
- Produces (exact): `interface ToolDiffFile { type: "add" | "update"; relativePath: string; filePath: string; patch: string; additions: number; deletions: number }` and `buildDiffMetadata(observation: AcpToolCallObservation): { files: ToolDiffFile[] } | undefined` — `undefined` when the observation has no usable diff block (no `path`, or neither text side present). One file entry per diff block, in content order.

Patch construction (whole-file single hunk, no diff library):
- Modified (`oldText` present): `--- a/<path>` / `+++ b/<path>` / `@@ -1,<oldN> +1,<newN> @@` / one `-` line per old line / one `+` line per new line. `type: "update"`.
- Added (`oldText` absent, `newText` present): `--- /dev/null` / `+++ b/<path>` / `@@ -0,0 +1,<newN> @@` / `+` lines only. `type: "add"`.
- Lines split on `\n`; a single trailing newline does not produce an empty final line.
- `additions` = count of `+` body lines; `deletions` = count of `-` body lines (header lines excluded from both).

- [ ] **Step 1: Write the failing tests** — in `tool-display.test.ts`, all with concrete inputs asserting the full patch string plus counts: (a) modified file, `oldText: "alpha\nbeta\n"`, `newText: "alpha\ngamma\ndelta\n"`, path `src/a.ts` → patch equals `--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1,3 @@\n-alpha\n-beta\n+alpha\n+gamma\n+delta\n` (trailing newline optional but consistent), `type: "update"`, `additions: 3`, `deletions: 2`; (b) added file (`oldText` absent, `newText: "one\n"`, path `src/b.ts`) → `--- /dev/null\n+++ b/src/b.ts\n@@ -0,0 +1,1 @@\n+one`, `type: "add"`, `additions: 1`, `deletions: 0`; (c) no diff block, and a path-less diff block, each return `undefined`; (d) two diff blocks produce two entries in content order.

- [ ] **Step 2: Run to verify they fail** — `test-gate -- ./node_modules/.bin/vitest run src/plugin/acp/tool-display.test.ts`; expected FAIL (`buildDiffMetadata` missing).

- [ ] **Step 3: Implement** `buildDiffMetadata` per the construction rules above (pure function; reads only `observation.content` diff chunks).

- [ ] **Step 4: Run to verify they pass** — same command; expected PASS.

- [ ] **Step 5: Commit** — `feat(acp): build tui patch metadata from agy diff blocks`

### Task 3: Gateway attaches metadata on complete

**Files:**
- Modify: `src/plugin/acp/host/opencode-tool-part-gateway.ts`
- Test: `src/plugin/acp/host/opencode-tool-part-gateway.test.ts` (extend)

**Interfaces:**
- Consumes: Task 2's `buildDiffMetadata`; the existing `reflect()` status dispatch.
- Produces: for a `completed` observation of a `diff: true` tool (`mapToolForDisplay(observation.name ?? observation.title ?? "tool").diff === true`) with usable diff blocks, `complete` is called with `metadata: buildDiffMetadata(observation)`; all other completed calls (and diff tools with no usable blocks) call `complete` without `metadata`.

- [ ] **Step 1: Write the failing tests** — in `opencode-tool-part-gateway.test.ts`: (a) completed `edit_file` observation with a diff block asserts the mocked `complete` received `metadata.files[0]` matching `{ type: "update", relativePath: "src/a.ts", filePath: "src/a.ts", patch: <contains "@@" and "+new">, additions: 1, deletions: 1 }`; (b) completed `edit_file` without diff blocks asserts `complete` received no `metadata` key; (c) completed non-diff tool (e.g. `run_command`) with a stray diff block asserts no `metadata`; (d) existing narration-fallback tests remain green (host returning `false` still resolves `false`).

- [ ] **Step 2: Run to verify they fail** — `test-gate -- ./node_modules/.bin/vitest run src/plugin/acp/host/opencode-tool-part-gateway.test.ts`; expected FAIL (no metadata passed).

- [ ] **Step 3: Implement** — in `reflect()`'s `COMPLETED_STATUS` branch, compute `const metadata = spec.diff ? buildDiffMetadata(observation) : undefined` and pass `...(metadata !== undefined ? { metadata } : {})` to `toolPart.complete`.

- [ ] **Step 4: Run to verify they pass** — same command; expected PASS.

- [ ] **Step 5: Commit** — `feat(acp): attach edit diff metadata to completed tool parts`

### Task 4: Docs + full verification

**Files:**
- Modify: `docs/ARCHITECTURE.md` (tool display / native parts section)
- Modify: `docs/ACP-AGENTS-OVERLAY.md` (mapping bullet)

- [ ] **Step 1: Docs** — one short paragraph in `ARCHITECTURE.md` (near the native tool-part description): for edit-family tools the gateway builds `metadata.files[]` (`type`/`relativePath`/`filePath`/`patch`/`additions`/`deletions`) from agy's `{ type: "diff", path, oldText?, newText? }` content blocks as a whole-file single-hunk unified diff, and completes without metadata when agy sends no diff (nothing fabricated). One sentence in the overlay bullet. Both in formal technical English.

- [ ] **Step 2: Full pipeline** — `lowprio -- python3 scripts/verify_pipeline.py`; expected PASS (typecheck, knip, doc drift, npm test).

- [ ] **Step 3: Commit** — `docs(acp): document edit diff metadata for native tool parts`

- [ ] **Step 4: Live acceptance is owner-driven and NOT PERFORMED here** — record in the final report: doctor must show native display mode engaged, an agy edit must produce a tool part whose metadata carries `files[].patch` and render the split diff in the dev TUI (requires fork Phase 2a landed + a rebuilt plugin dist + a live agy edit turn). Per spec 5.3: deterministic observables only; `NOT PERFORMED` with the exact blocker until that run happens. Push/PR/merge waits for the owner instruction.
