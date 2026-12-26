# ask_question TUI Form Fix (Phase 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An agy elicitation form mounts the native `FormPrompt` in the TUI session view and its answer reaches the plugin gateway; the headless fallback is unchanged.

**Architecture:** Reproduction-first. A hermetic data-path test pins `form.created` -> client store -> `FormPrompt` mount; a live owner-driven ladder (spec section 3.2) locates the first broken link; the fix lands at that link only; the hermetic test remains as the regression pin.

**Tech Stack:** SolidJS/OpenTUI (`packages/tui`), `@opencode/client` data layer, `bun test` with `createAppFixture`, live agy 1.6.3 for owner-driven steps.

**Spec:** `docs/superpowers/specs/2026-12-27-acp-display-surfaces-fork-design.md` (section 3 for this phase; section 2 grounding facts)

## Global Constraints

- Branch `acp-form-fix` based on `origin/dev`; Conventional Commits; fork-only (no upstream PRs).
- Minimal fix (spec 3.3): never change the 5-minute form wait, cancellation semantics, or the headless path.
- Tests are hermetic per the `tui-tests` skill: no real server, no agy. Run `bun test` from package directories, never the repo root.
- Read the `tui-tests` skill before writing or changing any TUI test.
- Live steps are owner-driven; record evidence per rung; `NOT PERFORMED` only with the exact blocker.

## Review Focus

- A form arrives while the user is on another tab; returning to the session must show it (drafts preserve in-progress answers). Pin: Task 4 live ladder step 4.
- An external-only (or empty-fields) form must still mount and be cancellable. Pin: Task 1 second test.
- A reply racing an already-settled form must degrade gracefully (`AlreadySettledError` path in `packages/client/src/solid/data.ts:570-575`), never crash the route. Pin: Task 1 double-reply assertion.
- A missed `form.created` (SSE reconnect) must be caught up by attach-time `session.form.sync`. Pin: Task 2 ladder step 5.
- Global-sentinel forms (`"global"` owner, MCP elicitations) keep their location handling. Pin: Task 1 assertion that a global form is untouched by session-scoped store writes.

---

### Task 1: Hermetic data-path pin (form.created to FormPrompt)

**Files:**
- Create: `packages/tui/test/session-form.test.tsx`

**Interfaces:**
- Consumes: `createAppFixture` (`packages/tui/test/fixture/app`), `createEventStream`/`createFetch` (`packages/tui/test/fixture/tui-client`), `tmpdir` (`packages/tui/test/fixture/fixture`), frame waits per the `tui-tests` skill; form payload shape from `@opencode/schema` `Form.Info` (fields: `{ key: "target", type: "string", options: [{ value: "staging", label: "Staging" }] }`, `metadata: { kind: "question" }`).
- Produces: the regression tests `form.created mounts FormPrompt in the session route`, `reply reaches the session form reply API`, `external-only form mounts and cancels`; the diagnosis signal for Task 3 (which assertion fails, if any).

- [ ] **Step 1: Write the failing-or-green data-path test**

Follow the mock-fetch + event-stream pattern of `packages/tui/test/app-lifecycle.test.tsx`: serve `/api/session` with one fixture session (`ses_fix`, location `/fixture`), serve `GET /api/session/{id}/form` (the `session.form.sync` list call) with an empty list, open the session route, then inject a `form.created` SSE event into the event stream with a form whose `sessionID` is `ses_fix`. Assertions, in order: (1) the store gains it: `data.session.form.list("ses_fix")` contains the form id; (2) the frame renders the form title so `FormPrompt` mounted; (3) selecting the option and confirming produces a `POST`-shaped reply request to the session form reply endpoint. Add the two variant tests: an external-only form (`{ key: "authorization", type: "external", url: "https://example.com" }`) mounts and escape cancels (cancel request asserted); a second reply after settlement resolves through the `AlreadySettledError` path without an unhandled rejection.

- [ ] **Step 2: Run and record the outcome**

Run: `cd packages/tui && bun test test/session-form.test.tsx`
Expected: either RED (record exactly which assertion fails and at which layer: store update vs mount vs reply; that is a diagnosis, not a blocker) or GREEN (data path sound). Do not fix anything in this task.

- [ ] **Step 3: Commit the test regardless of color**

```bash
git add packages/tui/test/session-form.test.tsx
git commit -m "test(tui): pin form.created to FormPrompt mount in the session route"
```

---

### Task 2: Live reproduction ladder (owner-driven)

**Files:**
- Create: none committed; evidence is captured into the task report.

**Interfaces:**
- Consumes: the elected background server (`opencode service status`, `opencode service get password`), the dev TUI (`bun run dev:live` from a development worktree of this repo), the antigravity-acp plugin already active on the server via dev-install.
- Produces: the diagnosis record — the first broken rung of spec section 3.2, with evidence per rung. This is the input Task 3 dispatches on.

- [ ] **Step 1: Capture the server-side rungs**

Start an SSE listener on the elected server's event stream filtered to `form.` events (curl with the service password), and poll `GET /api/form` before and after. Owner forces agy to ask a question in the dev TUI session (prompt it to use its question flow, as in the prior attempt).

- [ ] **Step 2: Read the ladder**

Expected sequence: (a) plugin diagnostic "form created" with form id and session id; (b) `form.created` visible on the SSE capture; (b2) `GET /api/form` lists the pending form; (c) TUI mounts `FormPrompt` (owner sees it; screenshot into the report); (d) answering resolves `form.replied` and the agy turn continues.

- [ ] **Step 3: Catch-up rung**

With a form still pending, restart the dev TUI (leave the server running): the attach-time `data.session.form.sync` must surface the form without a new event.

- [ ] **Step 4: Record the diagnosis and gate**

Write the rung-by-rung evidence into the task report and name the first broken rung. GATE: if the broken rung is not one of (b) server event forwarding, (c) client data layer, or (d) session route gating, or it contradicts Task 1's outcome, STOP and report `NEEDS_PLAN_REVISION` instead of implementing.

---

### Task 3: Minimal fix at the diagnosed link

**Files:**
- Modify: exactly one of the following, per the Task 2 diagnosis:
  - Client data layer: `packages/client/src/solid/data.ts` (the `form.created` handler around line 1761 or `session.form.sync` around line 2620)
  - Session route: `packages/tui/src/routes/session/index.tsx` (the `forms()` memo around line 247 or the render switch around line 1972)
  - Core event forwarding: the Bus-to-SSE forwarding of ephemeral `form.*` events in `packages/core` (locate during fix; keep the insertion thin per the fork rebase policy)

**Interfaces:**
- Consumes: the Task 2 diagnosis record and Task 1's test as the red/green driver.
- Produces: the fixed link with Task 1's tests green, plus one focused new test at the broken layer when the regression is not already covered by Task 1's file.

- [ ] **Step 1: Write the failing test at the broken layer** (skip if Task 1's test already fails at this layer and covers the defect)

- [ ] **Step 2: Implement the minimal fix** — first broken link only; no speculative hardening; headless path and form-wait semantics untouched

- [ ] **Step 3: Run to green**

Run: `cd packages/tui && bun test test/session-form.test.tsx` (plus the broken layer's own package tests)
Expected: PASS

- [ ] **Step 4: Commit**

```bash
git add <the files actually touched>
git commit -m "fix(<scope>): surface plugin-created elicitation forms in the session view"
```

Scope `<scope>` by where the fix landed: `tui`, `client`, or `core`.

---

### Task 4: Verification, live acceptance, docs

**Files:**
- Modify: `docs/superpowers/specs/2026-12-27-acp-display-surfaces-fork-design.md` (Status line and section 3.5 acceptance note only)

**Interfaces:**
- Consumes: Tasks 1-3 complete; the Review Focus list.
- Produces: the phase-1 acceptance record.

- [ ] **Step 1: Full local verification**

Run: `cd packages/tui && bun test` (affected files at minimum), then `bun run check` from the repository root.
Expected: PASS, no new warnings.

- [ ] **Step 2: Owner-driven live acceptance**

Rerun the Task 2 ladder end-to-end on the fixed branch: form mounts, answer flows back (`form.replied` seen by the plugin gateway, agy turn continues), decline path cancels cleanly, and a headless `opencode run` question still falls back to the numbered-text form (unchanged). Review Focus items 1 and 4 exercised live (tab-away and return; TUI restart catch-up). Record PASS or `NOT PERFORMED` with the exact blocker.

- [ ] **Step 3: Update the spec status and commit**

```bash
git add docs/superpowers/specs/2026-12-27-acp-display-surfaces-fork-design.md
git commit -m "docs: mark phase 1 (ask_question form rendering) delivered in the display surfaces spec"
```

- [ ] **Step 4: Stop before landing**

Merging `acp-form-fix` into `dev` is the owner's call, not a plan task.

