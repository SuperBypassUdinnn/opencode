# ACP Display Surfaces in the Fork — Design Spec

Status: Phase 1 delivered; Phase 2a delivered; Phase 2b delivered (live-verified); Phase 2c delivered (live-verified)
Date: 2026-12-27
Repository: personal fork `opencode` (branch `dev`; fork-only strategy, no upstream PRs from this work)
Origin: re-evaluation of the parked ask_question workstream plus native tool display, now enabled by fork-local core changes. Contract sources: upstream issues anomalyco/opencode #73708 (Plugin API for display-only tool parts from external agent runtimes) and #70022 (metadata on provider-executed tool results, so ACP agents can show edit/write diff views) — both filed by the owner. Implementation baseline: the owner's proof-of-concept patch `~/.local/state/opencode-work/acp-tool-parts/core-route3.patch` (2026-12-18, 760 lines), whose architecture this spec adopts.

Related context: the antigravity-acp plugin (`~/.clone/Github/SuperBypassUdinnn/opencode-antigravity-acp`) already consumes the proposed API via runtime feature detection; its phase-A branch is pending landing by the owner and must not carry this work.

## 1. Purpose and success criteria

Two workstreams under one spec:

- **Phase 1 — ask_question**: when the external agy runtime asks the user a question (ACP `elicitation/create` bridged to an OpenCode form), the TUI shows the native interactive form. The numbered-text fallback stays only for headless runs (`opencode run`), matching the plugin's existing design.
- **Phase 2 — native tool parts and diffs**: agy tool calls render as native OpenCode tool cards (running/completed/failed states, redacted arguments, todo normalization), and edit-family calls carry diff metadata so the existing TUI edit card renders its split/unified diff view with zero TUI changes.

Success criteria:

1. A forced agy question in a TUI session mounts `FormPrompt`; the answer reaches agy; a declined question cancels cleanly.
2. An agy session shows tool cards with correct states; edit-family calls show a rendered diff when agy provides diff content, and a generic card when it does not (no fabrication).
3. Display-only parts never enter model context, compaction input, or continuation logic.
4. Fork-sync cost stays bounded: the phase-2a core change is a new-file service plus thin insertions; the replayed diff on each upstream release stays small and reviewable.

## 2. Grounding facts (verified in code, 2026-12-27)

- The form pipeline is complete on v2.6.7: core `Form` service (`packages/core/src/form.ts`, Effect service; ephemeral events `form.created` / `form.replied` / `form.cancelled` in `packages/schema/src/form.ts:173-175`; 10-minute retention for settled forms), `GET /api/form` listing pending forms per location (`packages/core/src/plugin/skill/opencode/api/form.md`), client data layer handling `form.created` (`packages/client/src/solid/data.ts:1761-1768`) and syncing per session (`data.ts:2612-2630`), and the session route rendering the first pending form as `FormPrompt` in the bottom panel (`packages/tui/src/routes/session/index.tsx:1972-1975`, switch after permissions, before composer visibility). `FormPrompt` itself is a complete renderer for all field kinds (`packages/tui/src/routes/session/form.tsx`, parity fixture `packages/cli-rs/parity/component/E.9b-form.tsx`).
- The plugin side of ask_question is complete and hardened: `src/plugin/acp/host/opencode-form-gateway.ts` creates the form with `metadata: { kind: "question", agySessionId }` (identical to the built-in question tool's tag so the run client's headless cancellation applies), waits bounded (5 minutes), cancels on timeout/abandonment, and answers the elicitation so the agy turn always ends (error answer triggers agy's numbered-text fallback).
- The owner's single failed experience (form never rendered, turn stuck, manually cancelled before the timeout) predates the current plugin form gateway hardening; the code path is now complete end-to-end, so the root cause must be re-established by live reproduction, not assumed.
- The host API `ctx.session.toolPart` does not exist in v2.6.7 core (no `toolPart` on the plugin host session surface), so the plugin runs in narration mode today: agy tool calls appear as `[tool]` text lines without diffs.
- The plugin's native consumer is ready: `detectToolPartAPI` (`opencode-antigravity-acp/src/plugin/acp/host/opencode-tool-part-gateway.ts:153-162`) feature-detects `{ start, complete, fail }`; `reflect()` maps agy `tool_call`/`tool_call_update` onto them (start with redacted allowlisted input, complete with joined text output, fail with joined failure text; boolean false falls back to narration per call). The `AGY_TO_NATIVE` mapping table (`src/plugin/acp/tool-display.ts`) already carries `diff?: boolean` for the edit family, but `reflect()` currently never passes `metadata` to `complete()` — the diff is not yet carried to the host.
- The TUI edit card renders its split/unified diff only from the tool part's `metadata.files[].patch` via `parseApplyPatchFiles` (`packages/tui/src/routes/session/index.tsx:3746-3814`; `PatchDiff` component at `:3969` and `:4262`; component at `packages/tui/src/component/patch-diff.tsx`). This is the exact shape #70022 proposes to feed.
- Fork state: `dev` = upstream v2.6.7 + 9 CI/docs-only fork commits; `fork-base` tag = v2.6.7; `fork-sync` rebases `fork-base..dev` onto each new upstream release and force-pushes, so every core edit replays as a rebase-conflict candidate.

## 3. Phase 1 — ask_question form rendering

### 3.1 Goal

With a TUI attached to the session, an agy elicitation mounts the native `FormPrompt`; the reply or cancellation flows back through the form events to the plugin gateway and on to agy. Headless runs keep the existing auto-cancel + numbered-text fallback.

### 3.2 Root-cause reproduction protocol (before any fix)

Owner-driven, live, with the current plugin build and the current fork TUI:

1. Start a TUI session in a test project with the antigravity-acp plugin active (dev-install checkout).
2. Force agy to ask a question (prompt it to use its question/ask flow, as in the single prior attempt).
3. Observe the ladder, stopping at the first broken link:
   - a. Plugin diagnostics: form created (form id, session id) and the gateway entering its wait.
   - b. Server: `GET /api/form` lists the pending form for the location; `form.created` event on the SSE stream.
   - c. Client data layer: `store.session.form[sessionID]` contains the form (the `form.created` handler at `data.ts:1761` ran; or `session.form.sync` fetched it).
   - d. TUI session route: `forms()` memo resolves non-empty; `FormPrompt` mounts in the bottom panel.
   - e. Interaction: answering resolves `form.replied`; the elicitation completes and the agy turn continues.
4. Evidence: log excerpts per rung; a screenshot of the mounted form when reached. Any `NOT PERFORMED` rung records its exact blocker.

### 3.3 Fix policy

- Fix the first broken link only; minimal, localized change. Do not change the 5-minute bound, the cancellation semantics, or the headless path.
- Leading hypotheses, in order: stale observation from the pre-hardening plugin build; a timing/sync gap between `form.created` event delivery and the session route's subscription; a session-route gating condition. The reproduction decides; no speculative hardening.

### 3.4 Regression tests

Hermetic TUI test following the `tui-tests` skill and the existing form parity patterns: render the session route with a data context into which a `form.created` event (form with `metadata.kind = "question"` and one string field) is injected mid-session; assert `FormPrompt` mounts and remains mounted; reply through the prompt and assert the reply API call. Runs under `bun test` from `packages/tui` with the fixture conventions (created renderer cleanup, injected clock where needed, 30s budget).

### 3.5 Acceptance

The reproduction ladder passes end-to-end (owner-verified live), and the hermetic regression test is green. If live verification is impossible, `NOT PERFORMED` is recorded with the exact blocker and the phase does not claim PASS.

Delivered 2026-12-27. Root cause found by the live ladder: the plugin's `form.create` path publishes `form.created` / `form.replied` / `form.cancelled` without a `location` envelope field, and the client dispatcher dropped every locationless event (except catalog events) before the form handlers. Fix in `packages/client/src/solid/data.ts`: all three `form.*` events are applied regardless of `event.location`; session-owned forms are stored verbatim and a locationless `global` form falls back to `defaultLocation()`. Hermetic regression tests in `packages/tui/test/session-form.test.tsx` (8 pass, including locationless variants). Owner-verified live: form mounts, tab-away/return preserves it, reply flows back to agy, decline cancels cleanly, and restart catch-up surfaces a pending form.

Follow-up from live acceptance, fixed in the plugin mapping (`opencode-antigravity-acp`): agy sends the free-text companion as a separate `<key>_other` property, which created a separate "Other" tab and locked left/right navigation in the text field. `mapElicitationSchema` now folds `<key>_other` into the options field as `custom: true` (inline last row on the same question) and `mapFormAnswer` routes custom text back to `<key>_other`; the single-select layout was owner-verified live (one question screen, inline custom row, no separate tab; SSE frame shows one field with `custom: true`), and answer routing is covered by plugin unit tests. Per-option descriptions are not available from agy 1.6.4's `ask_question` schema (options are plain strings), so none are shown; the TUI already renders `Option.description` if a future schema provides it.

## 4. Phase 2a — `session.toolPart` host API (#73708)

### 4.1 Contract

Adopted verbatim from #73708's required behavior, with the API shape the plugin already feature-detects:

| Behavior | Decision |
| --- | --- |
| Surface | `ctx.session.toolPart.{ start, complete, fail }` on the plugin host session object in `packages/core/src/plugin/host.ts`, next to `hook` and `synthetic` |
| Signatures (Promise surface) | `start({ sessionID, id, name, input? }) -> boolean`; `complete({ sessionID, id, output?, metadata? }) -> boolean`; `fail({ sessionID, id, message }) -> boolean` |
| Effect surface | Same operations with typed errors; the Promise adapter maps typed failures (no active step, real-id collision, terminal-state mismatch) to `false` |
| Display-only | Parts marked `displayOnly: true` on the persisted `AssistantTool` part and on the `SessionEvent.Tool.*` event data |
| Model visibility | Never in `toLLMMessages`, compaction input, or model context |
| Continuation | Display-only parts never drive a continuation step (`needsContinuation` stays false) |
| Step binding | Bound to the active step/assistant message of the session; a call with no active step resolves `false` (typed failure on the Effect surface) |
| Idempotency | Start and terminal operations idempotent per call id; parallel calls supported by id |
| Real-id protection | Refuse to overwrite a real provider or locally executed tool call id (start on an id owned by a real tool resolves `false`) |
| Settlement | Open display-only parts are settled by the same end-of-step sweep that settles other tool parts |
| Events | Published through the canonical session tool events so TUI, desktop, and web render without client-specific changes |

### 4.2 Architecture (adopted from the PoC)

- **New file** `packages/core/src/session/tool-parts.ts`: the `SessionToolParts` Effect service (Layer + node), exposing `start` / `complete` / `fail`; per-location resolution like other session services; owns pending display-only parts, their idempotency state, and terminal-state transitions. Registered in `instance.ts`, `internal.ts`, and the plugin host requirements group.
- **Host exposure** (`plugin/host.ts`): a location-aware resolver (same pattern the HTTP routes use to resolve a session's services) delegating to the service; the `toolPart` object added to the session surface.
- **Runner integration** (thin insertions, re-derived on current core):
  - Stream-event publisher: display-only parts are tracked in the same `tools` map as real tool calls, flagged `called/settled/displayOnly`, so the settlement sweep settles them coherently; starts publish `SessionEvent.Tool.Input.Started` (and the completion/failure events) with `displayOnly` carried in event data; they never set continuation flags.
  - `to-llm-message.ts`: filter `type === "tool" && displayOnly === true` out of model history.
  - `message-updater.ts`: write the `displayOnly` marker onto the persisted part.
- **Schema** (`packages/schema/src/session-message.ts`, `session-event.ts`): optional `displayOnly: boolean` on `AssistantTool` and on the tool event payloads.
- **SDK** (`packages/plugin/src/effect/session.ts`, `promise/adapter.ts`, `promise/session.ts`): expose `session.toolPart` on both surfaces.
- **Perf fixture** (`packages/core/perf/snapshot.ts`): provide the new node like the PoC did.

### 4.3 Rebase policy for fork-sync

- The service is a new file; every other touch point is a thin insertion (import + node registration + one filter expression + event-data field). The replayed fork diff stays small and mechanical.
- Runner internals moved between 2.5.1 (PoC base) and 2.6.7; exact call sites are re-derived during implementation against current core. The PoC defines the touch-point map and the semantics, not literal hunks.
- Keep the whole phase as one isolated fork commit (or a tight series) so a future rebase conflict resolves against one coherent change.

### 4.4 Tests and verification

Port the PoC's core tests and adapt to current core: plugin host fixture (`toolPart` present and location-resolved), session-runner tool events (display-only start/complete/fail publish canonical events with the marker), `toLLMMessages` exclusion, duplicate/real tool-id refusal, step settlement sweep, `needsContinuation` unaffected. Run from `packages/core` (`bun test`) plus `bun run check` at the root. E2E co-evolution: the engine-level proof is a live, owner-driven check in phase 2b (native mode engaged); unit coverage pins the contract hermetically.

Acceptance note (2026-12-27, branch `acp-tool-parts`):

- Hermetic contract tests green: `packages/schema/test/session-display-only.test.ts` (2 pass), `packages/core/test/session-tool-parts.test.ts` (3 pass), `packages/core/test/session-runner-tool-events.test.ts` (32 pass), `packages/core/test/session-step.test.ts`, `packages/core/test/session-step-duplicate-tool-id.test.ts`, `packages/core/test/session-runner-message.test.ts`, `packages/core/test/session-projector.test.ts` (126 pass across the 4 Wave 3 files), `packages/plugin/test/host.test.ts` (19 pass), `packages/core/test/plugin/` (903 pass including `tool-part-host.test.ts`).
- Full `packages/core` sweep (`--mem 3G` after the 1G default cap hit exit 137): zero `ToolParts` or missing-node failures; 6 timeouts in `test/session-shell.test.ts` are a pre-existing `SHELL=/bin/fish` environment mismatch (POSIX `while [ ... ]` syntax in the test's `launch()` helper).
- Root `bun run check`: 35/35 tasks, exit 0.
- `packages/core` and `packages/plugin` typecheck: clean (0 errors).
- Engine-level live proof (native mode engaged with agy) is deferred to Phase 2b per this spec.

## 5. Phase 2b — diff metadata from the plugin (#70022)

### 5.1 Contract

Feed the existing TUI edit card the shape it already renders: `metadata = { files: [{ path, patch, ... }] }` per `parseApplyPatchFiles` (`packages/tui/src/routes/session/index.tsx:3746`). No TUI changes in this phase.

### 5.2 Plugin changes (repository: opencode-antigravity-acp; new workstream after phase A lands)

1. Extend `AcpToolCallObservation.content` to carry ACP diff content blocks: `{ type: "diff", path?, oldText?, newText? }` alongside text chunks.
2. For edit-family tools (the existing `diff: true` flag in `AGY_TO_NATIVE`), build a unified patch from `oldText`/`newText` (new file when `oldText` is absent: added-file patch; path from the diff block or raw input) and pass `metadata: { files: [...] }` to `toolPart.complete()`.
3. No diff block from agy: complete without metadata — the generic card shows; nothing is fabricated.
4. Narration fallback unchanged: when the host refuses or fails, the synthesizer keeps the F-004 narration for that call.

### 5.3 Verification

- Plugin unit tests: diff-block extraction, patch construction (modified and added file), metadata passed on complete, no metadata when no diff block, narration fallback preserved.
- Live structural observables (owner-driven, same conventions as the engine suite): doctor reports native display mode engaged; an agy edit produces a tool part whose metadata carries `files[].patch`; a turn continues cleanly. Deterministic observables only; `NOT PERFORMED` with the exact blocker when prerequisites are missing.

## 6. Fork constraints and process

- Fork-only: no upstream PRs from this work; issues #73708 and #70022 stay open upstream as the contract record.
- Branch names: at most three hyphen-separated words, no type prefixes (e.g. `acp-form-fix`, `acp-tool-parts`); base on `origin/dev`; Conventional Commits (`feat(core): ...`, `fix(tui): ...`); merge to `dev` with `fork-check` green.
- Phase ordering: Phase 1, then 2a, then 2b. Phase 2b happens in the plugin repository on its own branch (never on the unlanded phase-A branch).
- Rebase discipline: new-file service; thin runner insertions; one coherent commit series for 2a so upstream replays stay mechanical.
- Commit gates follow the superpowers flow: this spec is committed on approval; the implementation plan is committed on plan approval before the first task.

## 7. Non-goals

- Approval/consent flow for agy-executed edits (agy keeps its own loop; display-only means display-only).
- Changes to auxiliary sessions (title/compaction/generate stay tool-free).
- Narration contract changes on hosts without the API (byte-compatible F-004 narration preserved).
- Desktop (Rune) and cli-rs Rust TUI parity for the new surfaces; the canonical session events keep them renderable later without protocol changes.
- Turn-level diff UI beyond what already exists (`session.diff` and the diff-viewer feature plugin are untouched).

## 8. Risks and mitigations

- **Fork-sync conflicts in runner files** (the hot upstream area): mitigate with the new-file service, thin insertions, and one coherent commit series; re-derive call sites per upstream jump.
- **Core evolution changes publisher/step semantics**: the contract table (4.1) is the source of truth; ported tests pin semantics so a re-derivation that breaks behavior fails loudly.
- **Display-only parts confusing projections or clients**: they publish through canonical events with the marker and render like normal tool parts; the PoC proved the pattern against the older core, and the ported tests re-prove it here.
- **Live verification depends on agy behavior and sign-in**: NOT PERFORMED convention with exact blockers; hermetic tests carry the regression protection.

## 9. Acceptance summary

1. Phase 1: reproduction ladder green end-to-end (owner-verified), hermetic TUI regression test green, no regression in headless fallback.
2. Phase 2a: core tests ported and green from `packages/core`; `bun run check` green; fork diff bounded to the committed series.
3. Phase 2b: plugin tests green (no-dist condition preserved); live structural observables PASS or NOT PERFORMED with the exact blocker.
4. Display-only invariant demonstrated by tests: absent from `toLLMMessages`, never a continuation trigger, settled by the step sweep.



## 10. Phase 2c: minimal edit diffs and per-session agy workdir

Owner-approved 2026-12-28 (P-20261228-01 in the config-repo proposal ledger;
implemented in `opencode-antigravity-acp`). Phase 2b pinned the edit patch as
a whole-file single hunk ("no diff library"); live acceptance
(`ses_d4651cdbbffe3bUntlLp0Brrm7`) showed two gaps this phase closes.

### 10.1 Minimal edit diffs

Revise §5.2 #2: the patch is built from a real minimal line diff between
`oldText` and `newText` (LCS dynamic programming, still no external diff
library), emitted as one or more unified hunks with at most three context
lines and truthful per-hunk and total addition/deletion counts. Files larger
than the bounded diff threshold (either side over 2000 lines) fall back to
the Phase 2b whole-file single hunk so memory stays bounded. When the texts
are identical, or agy sends no usable diff block, the gateway completes
without metadata — the nothing-fabricated invariant is unchanged. Header
forms (`--- a/<relativePath>` / `+++ b/<relativePath>`) and the added-file
(`@@ -0,0 +1,N @@`) and deleted-file (`@@ -1,N +0,0 @@`) shapes stay as in
Phase 2b.

### 10.2 Per-session agy workdir

`session/new` accepts a per-session `cwd` (probe 2026-12-28,
`~/.local/state/opencode-work/acp-phase2c-probe/`: agy reports the requested
cwd, not the child process cwd, so no per-location child multiplexing is
needed). The plugin resolves the OpenCode session's project directory from
the host session surface and passes it as the `session/new` cwd for that
session's turns (fresh, fork, and restore establishment paths); the agy child
process cwd stays the plugin host location and profile/env isolation is
untouched. Sessions without a resolvable directory (or hosts without the
session surface) keep today's behavior — fail-open.

### 10.3 Verification

- Plugin unit tests: minimal-hunk construction (single-line change yields a
  one-line hunk with true counts), added/deleted files, identical texts
  produce no metadata, large-file fallback, cwd threading (per-session cwd
  reaches `session/new`; fallback to the runtime cwd).
- Full plugin pipeline PASS; owner-run live acceptance: a 1-line edit renders
  a minimal hunk, and agy creates files inside the session's project
  directory in a non-plugin-project session.

Acceptance note (2026-12-28): delivered in `opencode-antigravity-acp` PR #65
(merged `82462a0`, after PR #58/#60/#61/#64). Post-merge CI PASS; owner-run
live acceptance PASS in a foreign project (1-line edit rendered minimal hunk
`@@ -7,7 +7,7 @@` with 1 addition / 1 deletion, and agy created files inside
the session's project directory). `dist/` rebuilt from `main`.
