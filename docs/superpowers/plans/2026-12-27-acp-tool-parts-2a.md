# ACP Tool Parts 2a — `session.toolPart` Host API Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `ctx.session.toolPart.{ start, complete, fail }` to the fork's plugin host so external runtimes (agy via antigravity-acp) can publish display-only tool parts that render as native tool cards but never enter model context.

**Architecture:** New Effect service `SessionToolParts` (`packages/core/src/session/tool-parts.ts`) holds the active step's display-tool publisher per session; the plugin host exposes a location-aware `toolPart` surface next to `form`; the stream-event publisher gains display-only tracking inside the existing `tools` map so the settlement sweeps and `needsContinuation` handle it coherently. All other touch points are thin insertions.

**Tech Stack:** Effect (LayerNode/makeLocationNode services), Schema (Effect), bun test, turbo.

**Spec:** `docs/superpowers/specs/2026-12-27-acp-display-surfaces-fork-design.md` (sections 4.1 contract table, 4.2 architecture, 4.3 rebase policy). The PoC `~/.local/state/opencode-work/acp-tool-parts/core-route3.patch` defines semantics; call sites in this plan were re-derived against current `dev` (`42bf889fc2`).

## Global Constraints

- Fork-only: no upstream PRs; issues #73708/#70022 stay open upstream as the contract record.
- Branch `acp-tool-parts` based on `origin/dev`; Conventional Commits (`feat(core): ...`); merge to `dev` only on owner decision with `fork-check` green.
- One coherent commit series; the service is a new file; every other touch point is a thin insertion so fork-sync replays stay mechanical (spec 4.3).
- Display-only invariant (spec 4.1): parts never enter `toLLMMessages`, compaction input, or continuation logic (`needsContinuation` stays false); settled by the same end-of-step sweep.
- Promise surface resolves `false` on typed failures (no active step, unknown session); refusals (real-id collision, terminal-state mismatch, repeat start) resolve `false` on both surfaces.
- Tests run via `test-gate -- bun test <file>` from the owning package directory, never from the repo root; heavy commands wrapped with `lowprio`; lint gate is `bun run check` at root.
- Artifacts (commit messages, docs, test names) in formal technical English.

## Review Focus

1. **Host call after the step ended** — a plugin calling `complete` post-step must resolve `false` and leave no dangling running part; pinned by the scope-close test (Task 2) and terminal-state tests (Task 3).
2. **Id collision with a real provider tool call** — `start` must refuse and leave the provider part untouched; pinned by the collision test (Task 3).
3. **Interrupted step with an open display part** — the existing `failUnsettledTools` "all" sweep settles it as failed; the normal-completion path needs the explicit `failUnsettledDisplayTools` call; pinned by the sweep test (Task 3/4).
4. **Model-context leakage** — a display-only part in an assistant message must vanish from `toLLMMessages` output including the aborted-cut path; pinned by the ported message test (Task 5).
5. **Projector drops the marker** — a `Tool.Input.Started` event with `displayOnly` must persist the marker on the part or the TUI renders it as a real tool; pinned by the projector test (Task 5).

## File Structure

- Create `packages/core/src/session/tool-parts.ts` — `SessionToolParts` Effect service: per-session registry of the active step's `{ assistantMessageID, displayTool }`, scope-bound registration, typed `NoActiveStep` failure.
- Create `packages/core/test/session-tool-parts.test.ts` — service contract tests.
- Create `packages/core/test/plugin/tool-part-host.test.ts` — host-surface wiring test.
- Modify `packages/schema/src/session-message.ts:175` — optional `displayOnly` on `AssistantTool`.
- Modify `packages/schema/src/session-event.ts` (`Tool.Input.Started`, ~line 311) — optional `displayOnly` on the event data.
- Modify `packages/core/src/session/runner/publish-stream-event.ts` — `displayOnly?: boolean` on the local `ToolState` (~line 116); `displayStart`/`displayComplete`/`displayFail`/`failUnsettledDisplayTools` effects; export `displayTool` + `failUnsettledDisplayTools` on the returned interface (~line 640); exclude display-only from `needsContinuation` (~line 656).
- Modify `packages/core/src/session/runner/step.ts` — import + `yield*` the service in `make` (~line 82 region); register in `attempt` after `createStreamEventPublisher` (~line 98-107); call `failUnsettledDisplayTools` in the settlement block after `failIncompleteTools` (~line 373).
- Modify `packages/core/src/session/runner/llm.ts` — add `SessionToolParts.node` to the `makeLocationNode` nodes list (~line 610).
- Modify `packages/core/src/session/runner/to-llm-message.ts` — `recorded` filter in `assistant` (~line 253-273).
- Modify `packages/core/src/session/message-updater.ts` — write the marker in `case "session.tool.input.started"` (~line 321).
- Modify `packages/core/src/instance.ts:126`, `packages/core/src/plugin/internal.ts` (nodes list ~line 196-214), `packages/core/src/plugin/host.ts` (resolver + `toolPart` surface + `requirements` ~line 733) — registration points.
- Modify `packages/core/perf/snapshot.ts:335`, `packages/core/test/plugin/fixture.ts:158`, `packages/core/test/session-step.test.ts`, `packages/core/test/session-step-duplicate-tool-id.test.ts` — add `SessionToolParts.node` to the layer groups that build the runner.
- Modify `packages/plugin/src/effect/session.ts` (tail), `packages/plugin/src/promise/session.ts` (tail), `packages/plugin/src/promise/adapter.ts` (~line 741, after `form`) — SDK surfaces.
- Modify `packages/core/test/session-runner-tool-events.test.ts`, `packages/core/test/session-runner-message.test.ts`, `packages/core/test/session-projector.test.ts` — ported/added tests.

## Waves

- Wave 1 (parallel): Task 1 (schema), Task 2 (service).
- Wave 2: Task 3 (publisher display-only) — needs Task 1's event field.
- Wave 3 (parallel): Task 4 (step wiring) needs Tasks 2+3; Task 5 (model visibility + projector marker) needs Task 1.
- Wave 4: Task 6 (SDK surfaces) — type-level; parallel-safe with 5 but sequenced for review.
- Wave 5: Task 7 (host exposure) needs Tasks 2+6.
- Wave 6: Task 8 (full-suite sweep, spec status, whole-branch checks).

---

### Task 1: Schema marker `displayOnly`

**Files:**
- Modify: `packages/schema/src/session-message.ts` (`AssistantTool`, after `executed`)
- Modify: `packages/schema/src/session-event.ts` (`SessionEvent.Tool.Input.Started` schema, after `name`)
- Test: `packages/schema/test/session-display-only.test.ts` (new)

**Interfaces:**
- Consumes: existing `AssistantTool` struct and `SessionEvent.Tool.Input.Started` event.
- Produces: `AssistantTool.displayOnly?: boolean`; `SessionEvent.Tool.Input.Started` data field `displayOnly?: boolean` — later tasks rely on these exact names.

- [ ] **Step 1: Write the failing test** — `packages/schema/test/session-display-only.test.ts`: decode an `AssistantTool` JSON payload carrying `displayOnly: true` (with a completed tool state) and assert the decoded field is `true`; decode the same payload without the field and assert `undefined`; decode a `session.tool.input.started` event payload carrying `displayOnly: true` and assert it round-trips. Follow the import/style conventions of an existing file in `packages/schema/test/` (e.g. `host.test.ts`).

- [ ] **Step 2: Run to verify it fails** — `cd packages/schema && test-gate -- bun test test/session-display-only.test.ts`; expected FAIL (unknown key / field absent).

- [ ] **Step 3: Implement** — add `displayOnly: Schema.Boolean.pipe(optional)` with the doc comment "Display-only tool part, shown in transcripts but never sent back to the model." to `AssistantTool`; add the same field (doc comment "Created by a host API for transcript display only; excluded from model history.") to `Tool.Input.Started`'s schema object. Nothing else in either file.

- [ ] **Step 4: Run to verify it passes** — same command; expected PASS. Then `cd packages/schema && lowprio -- bun run typecheck` (or the package's check script) exit 0.

- [ ] **Step 5: Commit** — `feat(schema): mark display-only tool parts on messages and tool events`

### Task 2: `SessionToolParts` service

**Files:**
- Create: `packages/core/src/session/tool-parts.ts`
- Test: `packages/core/test/session-tool-parts.test.ts` (new)

**Interfaces:**
- Consumes: `makeLocationNode`/LayerNode service pattern (mirror a small existing location service, e.g. `packages/core/src/session/title.ts`).
- Produces (exact):
  - `class NoActiveStep extends Schema.TaggedError<NoActiveStep>()("SessionToolPart.NoActiveStep", {})` — exported.
  - `interface Registration { readonly assistantMessageID: SessionMessage.ID; readonly displayTool: { start(input: { id: string; name: string; input?: Record<string, unknown> }): Effect.Effect<boolean>; complete(input: { id: string; output?: string; metadata?: Tool.Metadata | undefined }): Effect.Effect<boolean>; fail(input: { id: string; message: string }): Effect.Effect<boolean> } }` — the `displayTool` shape is what `createStreamEventPublisher` will expose in Task 3.
  - `Interface`: `register(sessionID: Session.ID, entry: Registration): Effect.Effect<void, never, Scope>` (internally `Effect.acquireRelease`; a newer registration replaces and releases the older one) and `active(sessionID): Effect.Effect<Registration, NoActiveStep>`. `Session.ID` is the same branded id `plugin/host.ts` decodes (`Session.ID` from `../session.js`).
  - `export const node` (location node) and `export class Service extends Context.Service<Service, Interface>()("@opencode/Session/ToolParts")`.

- [ ] **Step 1: Write the failing tests** — `session-tool-parts.test.ts`: (a) inside a scope, `register` then `active` returns the same registration; (b) after the scope closes, `active` fails with `NoActiveStep`; (c) a second `register` for the same session replaces the first (the first's release ran; `active` returns the new entry). Use the Effect test conventions of an existing `packages/core/test/session-*.test.ts` file.

- [ ] **Step 2: Run to verify it fails** — `cd packages/core && test-gate -- bun test test/session-tool-parts.test.ts`; expected FAIL (module missing).

- [ ] **Step 3: Implement** the service per the interfaces above. The registry is a `Map` keyed by session id held by the location node; `register` uses `Effect.acquireRelease` so the attempt's scope (already present — `step.ts` runs `Effect.forkScoped`) releases it.

- [ ] **Step 4: Run to verify it passes** — same command; expected PASS.

- [ ] **Step 5: Commit** — `feat(core): add the session tool parts registry service`

### Task 3: Publisher display-only tracking

**Files:**
- Modify: `packages/core/src/session/runner/publish-stream-event.ts`
- Test: `packages/core/test/session-runner-tool-events.test.ts` (append 5 ported tests)

**Interfaces:**
- Consumes: Task 1's event fields; existing `tools` map, `startAssistant()`, `LiveToolMetadata.clear`, `SessionEvent.Tool.{Input.Started, Called, Success, Failed}`, `failTool`.
- Produces (exact): on the publisher's returned interface — `displayTool: { start(input: { id: string; name: string; input?: Record<string, unknown> | undefined }): Effect.Effect<boolean, never, never>; complete(input: { id: string; output?: string | undefined; metadata?: Tool.Metadata | undefined }): Effect.Effect<boolean, never, never>; fail(input: { id: string; message: string }): Effect.Effect<boolean, never, never> }` and `failUnsettledDisplayTools(error: SessionError.Error): Effect.Effect<boolean, never, never>`. Task 4's `Registration.displayTool` is exactly the `displayTool` object.

Semantics (from spec 4.1 / PoC):
- `start`: an id already in the `tools` map returns `existing.displayOnly === true` (refuses real provider calls, recognizes repeats); otherwise sets `{ name, called: true, settled: false, providerExecuted: false, displayOnly: true }`, `startAssistant()`, publishes `Tool.Input.Started` with `displayOnly: true` then `Tool.Called` with `input ?? {}` and `executed: false`; resolves `true`.
- `complete`: only for a `displayOnly` part that is not settled; marks settled, `LiveToolMetadata.clear`, publishes `Tool.Success` with `content: [{ type: "text", text: output && output.length > 0 ? output : "(no output)" }]`, `metadata` passthrough, `executed: false`; resolves whether it applied.
- `fail`: same guard; publishes `Tool.Failed` with `error: { type: "tool.execution", message }`, `executed: false`.
- `failUnsettledDisplayTools`: iterates `tools`, fails every unsettled `displayOnly` part with the given error, resolves whether any failed.
- `record().needsContinuation` excludes `displayOnly` parts: `(tool) => !tool.providerExecuted && !tool.displayOnly && (tool.called || tool.settled)`.

- [ ] **Step 1: Write the failing tests** — append the 5 PoC tests to `session-runner-tool-events.test.ts`, adapted to the current helpers in that file (`capture()` and `StreamEvent.toolInputStart` already exist there): "display tool start publishes a display-only running part and never asks for continuation", "display tool completion settles once and ignores repeated terminal updates", "display tool failure publishes the error and an empty output records no output", "a display tool id colliding with a provider tool call is refused", "failUnsettledDisplayTools settles only open display parts". Event-type assertions use the literal strings `session.tool.input.started.1`, `session.tool.called.1`, `session.tool.success.2`, `session.tool.failed.2`.

- [ ] **Step 2: Run to verify they fail** — `cd packages/core && test-gate -- bun test test/session-runner-tool-events.test.ts`; expected FAIL (`displayTool` undefined).

- [ ] **Step 3: Implement** per the semantics above (thin additions inside `createStreamEventPublisher`; the `ToolState` type gains `displayOnly?: boolean`).

- [ ] **Step 4: Run to verify they pass** — same command; expected PASS (all pre-existing tests in the file still green).

- [ ] **Step 5: Commit** — `feat(core): publish display-only tool parts in the step stream publisher`

### Task 4: Step wiring (register + settle)

**Files:**
- Modify: `packages/core/src/session/runner/step.ts`
- Modify: `packages/core/src/session/runner/llm.ts` (node list)
- Modify: `packages/core/test/session-step.test.ts`, `packages/core/test/session-step-duplicate-tool-id.test.ts` (layer groups)

**Interfaces:**
- Consumes: Task 2's `SessionToolParts.Service`/`register`; Task 3's `publisher.displayTool`.
- Produces: an active registration for the duration of each step attempt; open display parts settle at step end.

- [ ] **Step 1: Write the failing test** — in `test/session-step.test.ts` add one Effect test using the file's existing layer/test conventions: fork a minimal step (TestLLM streams one text block, then finishes); poll `SessionToolParts.active(sessionID)` with a short retry deadline until the attempt's registration appears; call `registration.displayTool.complete({ id: "call_acp", output: "hi" })`; await the step outcome. Assert a `session.tool.success` event was published for `call_acp` with `executed: false`, and the step ended without a second LLM call (no continuation).

- [ ] **Step 2: Run to verify it fails** — `cd packages/core && test-gate -- bun test test/session-step.test.ts`; expected FAIL (missing `SessionToolParts` service / no registration).

- [ ] **Step 3: Implement** — in `step.ts` `make`, `yield*` `SessionToolParts.Service`; in `attempt`, immediately after `createStreamEventPublisher` (~line 98-107), `yield* toolParts.register(input.sessionID, { assistantMessageID: input.assistantMessageID, displayTool: publisher.displayTool })` (scope released with the attempt); in the settlement block after `yield* publisher.failIncompleteTools()` (~line 373), add `yield* publisher.failUnsettledDisplayTools({ type: "aborted", message: "Tool call ended without a terminal update" })`. In `llm.ts` add `SessionToolParts.node` to the `makeLocationNode` nodes list; add the node to the two test layer groups.

- [ ] **Step 4: Run to verify it passes** — same command; expected PASS. Also run `cd packages/core && test-gate -- bun test test/session-step-duplicate-tool-id.test.ts` (PASS).

- [ ] **Step 5: Commit** — `feat(core): bind display-only tool parts to the running step`

### Task 5: Model visibility + projector marker

**Files:**
- Modify: `packages/core/src/session/runner/to-llm-message.ts` (`assistant`, ~line 253-273)
- Modify: `packages/core/src/session/message-updater.ts` (`case "session.tool.input.started"`, ~line 321)
- Test: `packages/core/test/session-runner-message.test.ts` (append 1 ported test); `packages/core/test/session-projector.test.ts` (append 1 test)

**Interfaces:**
- Consumes: Task 1's `AssistantTool.displayOnly`.
- Produces: display-only parts are absent from `toLLMMessages` output; the persisted part carries `displayOnly: true`.

- [ ] **Step 1: Write the failing tests** — (a) in `session-runner-message.test.ts`, port the PoC test "display-only tool parts never enter model context": an assistant message with a text part plus a completed `displayOnly: true` tool part must convert to a single assistant message containing only the text. (b) in `session-projector.test.ts`, fold a `session.tool.input.started` event whose data carries `displayOnly: true` and assert the persisted assistant tool part has `displayOnly === true`.

- [ ] **Step 2: Run to verify they fail** — `cd packages/core && test-gate -- bun test test/session-runner-message.test.ts test/session-projector.test.ts`; expected FAIL on both.

- [ ] **Step 3: Implement** — in `assistant`, compute `const recorded = message.content.filter((item) => !(item.type === "tool" && item.displayOnly === true))` and use `recorded` for `kept`/`tail` exactly as the PoC diff shows (the aborted-cut path must also cut from `recorded`). In `message-updater.ts`, add `...(event.data.displayOnly === true ? { displayOnly: true } : {})` to the `AssistantTool.make` call.

- [ ] **Step 4: Run to verify they pass** — same command; expected PASS.

- [ ] **Step 5: Commit** — `feat(core): keep display-only tool parts out of model context`

### Task 6: SDK surfaces

**Files:**
- Modify: `packages/plugin/src/effect/session.ts` (tail)
- Modify: `packages/plugin/src/promise/session.ts` (tail)
- Modify: `packages/plugin/src/promise/adapter.ts` (after the `form` block, ~line 746)

**Interfaces:**
- Produces (exact, both files): `SessionToolPartStart { sessionID, id, name, input? }`, `SessionToolPartComplete { sessionID, id, output?, metadata? }`, `SessionToolPartFail { sessionID, id, message }`; `SessionToolPartApi` with Effect surface (`Effect.Effect<boolean, SessionToolPartError>`) in `effect/session.ts` and Promise surface (`Promise<boolean>`) in `promise/session.ts`; `SessionDomain` gains `readonly toolPart: SessionToolPartApi` next to `hook`.

- [ ] **Step 1: Write the failing test** — in `packages/plugin/test/host.test.ts` (the only existing test file there) add a test that a promise-mode host's `session.toolPart.start` resolves `false` when the underlying host effect fails (typed failure), using the file's existing fixture conventions; if the fixture cannot express this, pin the mapping with a direct adapter-level test in the same file instead.

- [ ] **Step 2: Run to verify it fails** — `cd packages/plugin && test-gate -- bun test test/host.test.ts`; expected FAIL (`toolPart` missing).

- [ ] **Step 3: Implement** — add the interfaces verbatim from the PoC (they are complete in `core-route3.patch`, `packages/plugin/src/effect/session.ts` and `promise/session.ts` hunks; Promise doc: "rejection carries a SessionToolPartError" is superseded by the spec — the adapter maps typed failures to a resolved `false`). In `adapter.ts`, after the `form` block, wire `toolPart: { start: (input) => run(host.session.toolPart.start(input).pipe(Effect.catchAll(() => Effect.succeed(false)))), ... }` for all three methods (import `Effect` where the file already imports it).

- [ ] **Step 4: Run to verify it passes** — same command; expected PASS. `cd packages/plugin && lowprio -- bun run typecheck` exit 0.

- [ ] **Step 5: Commit** — `feat(plugin): expose session.toolPart on both plugin SDK surfaces`

### Task 7: Host exposure

**Files:**
- Modify: `packages/core/src/plugin/host.ts` (resolver ~line 136; session surface after the `form` block ~line 660; `requirements` ~line 733)
- Modify: `packages/core/src/plugin/internal.ts` (nodes list), `packages/core/src/instance.ts:126`, `packages/core/test/plugin/fixture.ts:158`, `packages/core/test/plugin/host.ts` (fixture `session.toolPart` override)
- Test: `packages/core/test/plugin/tool-part-host.test.ts` (new)

**Interfaces:**
- Consumes: Task 2's service; the `sessionForms` resolver pattern (`host.ts:128-136`).
- Produces (exact): `ctx.session.toolPart.{ start, complete, fail }` — each `(input) => sessionToolParts(input.sessionID, (parts) => parts.<op>(input))`, i.e. the Effect surface typed with `NoActiveStep` and session-decode failures; `SessionToolParts.node` joins `requirements`.

- [ ] **Step 1: Write the failing test** — `tool-part-host.test.ts` using `makePluginTestLayer` + the `host()` fixture: (a) the built context's `session.toolPart` exposes `start`/`complete`/`fail`; (b) create a session through the context, call `toolPart.start({ sessionID, id, name: "run_command" })` with no active step and assert it resolves `false` on the promise surface / fails with `SessionToolPart.NoActiveStep` on the Effect surface; (c) register an active entry directly through `SessionToolParts.Service` (obtained from the fixture layer) with a `displayTool` spy, call `toolPart.start`, assert the spy received `{ id, name }` and the call resolved `true`. Cross-location resolution is deliberately not hermetically tested here: it is code-identical to `sessionForms` and is exercised live in Phase 2b — record that in the test as a comment.

- [ ] **Step 2: Run to verify it fails** — `cd packages/core && test-gate -- bun test test/plugin/tool-part-host.test.ts`; expected FAIL (`toolPart` missing on the surface).

- [ ] **Step 3: Implement** — add the `sessionToolParts` resolver (verbatim pattern of `sessionForms`, swapping `Form.Service` for `SessionToolParts.Service`), the `toolPart` block on the session surface, `const toolParts = yield* SessionToolParts.Service` in `makeFactory`, and `SessionToolParts.node` in `requirements`, `internal.ts` nodes, `instance.ts` nodes, `test/plugin/fixture.ts` nodes, and the `host.ts` test fixture (`toolPart: overrides.session?.toolPart ?? { start/complete/fail: () => Effect.die("unused session.toolPart.*") }`).

- [ ] **Step 4: Run to verify it passes** — same command; expected PASS. Then `cd packages/core && test-gate -- bun test test/plugin/` (all plugin host tests still green — the fixture change touches every plugin test).

- [ ] **Step 5: Commit** — `feat(core): expose session.toolPart on the plugin host surface`

### Task 8: Suite sweep, perf fixture, spec status

**Files:**
- Modify: `packages/core/perf/snapshot.ts:335` (layer group)
- Modify: any additional `packages/core/test/*.test.ts` layer groups that fail with a missing `SessionToolParts` service (candidates seen in the repo: `bus-session-routing.test.ts`, `session-activation.test.ts`, `session-archive.test.ts`, `session-asset.test.ts`, `instruction-state.test.ts`, `instructions/cache/harness.ts`, `models/session-history.simple.tear.ts`, `src/session/move.ts`, `src/session.ts` — only those that actually construct the runner)
- Modify: `docs/superpowers/specs/2026-12-27-acp-display-surfaces-fork-design.md` (status + 4.4 acceptance note)

**Interfaces:**
- Consumes: everything above.
- Produces: green `packages/core` suite; green root check; spec status updated.

- [ ] **Step 1: Run the full core suite and fix missing-node failures** — `cd packages/core && test-gate -- bun test`; for every failure of the form "Service not found: @opencode/Session/ToolParts", add `SessionToolParts.node` to that file's `LayerNode.group([...])` (same line style as `ToolOutput.node`). Re-run until green. Do not touch anything else in those files.

- [ ] **Step 2: Perf fixture** — add `SessionToolParts.node` to the `AppNodeBuilder.build` group in `packages/core/perf/snapshot.ts` (`session()`), mirroring the PoC hunk.

- [ ] **Step 3: Root gate** — `lowprio -- bun run check` from the repo root; expected all tasks exit 0.

- [ ] **Step 4: Fork-diff size check** — `git diff --stat origin/dev..HEAD`; expected: one new file (`tool-parts.ts`) plus thin insertions; confirm the series is `feat(schema)`, `feat(core)` x5 in that order (spec 4.3: one coherent series).

- [ ] **Step 5: Spec status** — update the spec status line to "Phase 1 delivered; Phase 2a delivered; Phase 2b pending" and append a 4.4 acceptance note: hermetic contract tests green (list the files), `bun run check` green, engine-level live proof deferred to Phase 2b per spec. Commit `docs: mark phase 2a (session.toolPart host API) delivered in the display surfaces spec`.

- [ ] **Step 6: Push is NOT part of this task** — landing (push/PR/merge) waits for the owner decision per the fork rules.

## Verification summary (phase level)

- `cd packages/core && test-gate -- bun test` green (ported PoC tests + new service/host/projector tests).
- `cd packages/schema && test-gate -- bun test test/session-display-only.test.ts` green; `cd packages/plugin && test-gate -- bun test test/host.test.ts` green.
- `lowprio -- bun run check` at root, all tasks exit 0.
- Display-only invariant proven by tests: `toLLMMessages` exclusion (Task 5), `needsContinuation` exclusion (Task 3), step-sweep settlement (Tasks 3/4).
- Engine-level live proof (native mode engaged with agy) is Phase 2b's live acceptance, per spec 4.4.
