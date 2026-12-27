/** @jsxImportSource @opentui/solid */
import type { OpenCodeEvent } from "@opencode/client"
import { testRender } from "@opentui/solid"
import { expect, test } from "bun:test"
import type { ParentProps } from "solid-js"
import { ConfigProvider } from "../src/config"
import { ClientProvider, useClient } from "../src/context/client"
import { DataProvider, useData } from "../src/context/data"
import { LocationProvider } from "../src/context/location"
import { createAppFixture } from "./fixture/app"
import { tmpdir } from "./fixture/fixture"
import { createApi, createEventStream, createFetch, json } from "./fixture/tui-client"
import { TestTuiContexts } from "./fixture/tui-environment"
import { createTuiResolvedConfig } from "./fixture/tui-runtime"

type FormInfo = Extract<OpenCodeEvent, { type: "form.created" }>["data"]["form"]

const fixtureLocation = { directory: "/fixture" }

const fixtureSession = {
  id: "ses_fix",
  title: "Form fixture session",
  projectID: "proj_fixture",
  location: fixtureLocation,
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 1, updated: 2 },
}

const questionForm: FormInfo = {
  id: "frm_1",
  sessionID: fixtureSession.id,
  title: "Deploy settings",
  metadata: { kind: "question" },
  fields: [
    {
      key: "target",
      type: "string",
      options: [
        { value: "staging", label: "Staging" },
        { value: "production", label: "Production" },
      ],
    },
  ],
}

const externalForm: FormInfo = {
  id: "frm_ext",
  sessionID: fixtureSession.id,
  title: "Authorize access",
  metadata: { kind: "question" },
  fields: [
    {
      key: "authorization",
      type: "external",
      url: "https://example.com",
      title: "Authorize access",
    },
  ],
}

const config = createTuiResolvedConfig()

async function wait(predicate: () => boolean, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for condition")
    await Bun.sleep(10)
  }
}

function FormDataProvider(props: ParentProps) {
  return (
    <ConfigProvider config={config}>
      <DataProvider directory={fixtureLocation.directory}>
        <LocationProvider>{props.children}</LocationProvider>
      </DataProvider>
    </ConfigProvider>
  )
}

function emitFormCreated(events: ReturnType<typeof createEventStream>, form: FormInfo) {
  events.emit({
    id: `evt_created_${form.id}`,
    created: 10,
    location: fixtureLocation,
    type: "form.created",
    data: { form },
  })
}

async function mountDataProbe(override?: Parameters<typeof createFetch>[0]) {
  const events = createEventStream()
  const calls = createFetch(override, events)
  let data!: ReturnType<typeof useData>
  let client!: ReturnType<typeof useClient>

  function Probe() {
    data = useData()
    client = useClient()
    return <box />
  }

  const app = await testRender(() => (
    <TestTuiContexts directory={fixtureLocation.directory}>
      <ClientProvider api={createApi(calls.fetch)}>
        <FormDataProvider>
          <Probe />
        </FormDataProvider>
      </ClientProvider>
    </TestTuiContexts>
  ))
  await wait(() => client.connection.status() === "connected")
  return {
    app,
    data,
    events,
    dispose() {
      app.renderer.destroy()
    },
  }
}

async function openSessionApp(
  statePath: string,
  hooks: {
    formList?: () => Response | Promise<Response>
    onReply?: (url: URL, request: Request) => Response | Promise<Response>
    onCancel?: (url: URL, request: Request) => Response | Promise<Response>
  } = {},
) {
  const formSyncRequested = Promise.withResolvers<void>()
  const setup = await createAppFixture({
    width: 100,
    height: 30,
    state: statePath,
    config: { animations: false, tabs: { mode: "on" } },
    args: { sessionID: fixtureSession.id },
    fetch: (url, request) => {
      if (url.pathname === "/api/session") return json({ data: [fixtureSession], cursor: {} })
      if (url.pathname === `/api/session/${fixtureSession.id}`) return json({ data: fixtureSession })
      if (url.pathname === `/api/session/${fixtureSession.id}/message`) return json({ data: [], cursor: {} })
      if (url.pathname === `/api/session/${fixtureSession.id}/inbox`) return json({ data: [], cursor: {} })
      if (url.pathname === `/api/session/${fixtureSession.id}/permission`) return json({ data: [] })
      if (url.pathname === `/api/session/${fixtureSession.id}/form` && request.method === "GET") {
        formSyncRequested.resolve()
        return hooks.formList?.() ?? json({ data: [] })
      }
      if (request.method === "POST" && /^\/api\/session\/ses_fix\/form\/[^/]+\/reply$/.test(url.pathname)) {
        return hooks.onReply?.(url, request) ?? new Response(null, { status: 204 })
      }
      if (request.method === "DELETE" && /^\/api\/session\/ses_fix\/form\/[^/]+$/.test(url.pathname)) {
        return hooks.onCancel?.(url, request) ?? new Response(null, { status: 204 })
      }
      return undefined
    },
  })
  await setup.ready
  await formSyncRequested.promise
  await setup.waitForFrame((frame) => frame.includes(fixtureSession.title))
  return setup
}

test("form.created mounts FormPrompt in the session route", async () => {
  const probe = await mountDataProbe()
  try {
    emitFormCreated(probe.events, questionForm)
    await wait(() => probe.data.session.form.list(fixtureSession.id)?.some((form) => form.id === questionForm.id) === true)
    expect(probe.data.session.form.list(fixtureSession.id)?.map((form) => form.id)).toEqual([questionForm.id])
  } finally {
    probe.dispose()
  }

  await using state = await tmpdir()
  const replies: Array<{ method: string; pathname: string; body: unknown }> = []
  const replySent = Promise.withResolvers<void>()
  await using setup = await openSessionApp(state.path, {
    onReply: async (url, request) => {
      replies.push({ method: request.method, pathname: url.pathname, body: await request.json() })
      replySent.resolve()
      return new Response(null, { status: 204 })
    },
  })

  emitFormCreated(setup.events, questionForm)
  await setup.waitForFrame((frame) => frame.includes(questionForm.title) && frame.includes("Staging"))
  expect(setup.captureCharFrame()).toContain(questionForm.title)

  setup.mockInput.pressEnter()
  await replySent.promise
  await setup.waitForFrame((frame) => !frame.includes(questionForm.title))
  expect(replies).toEqual([
    {
      method: "POST",
      pathname: `/api/session/${fixtureSession.id}/form/${questionForm.id}/reply`,
      body: { answer: { target: "staging" } },
    },
  ])
})

test("reply reaches the session form reply API", async () => {
  await using state = await tmpdir()
  const requests: Array<{ method: string; pathname: string; body: unknown }> = []
  const replyReceived = Promise.withResolvers<void>()
  await using setup = await openSessionApp(state.path, {
    onReply: async (url, request) => {
      requests.push({ method: request.method, pathname: url.pathname, body: await request.json() })
      replyReceived.resolve()
      return new Response(null, { status: 204 })
    },
  })

  emitFormCreated(setup.events, questionForm)
  await setup.waitForFrame((frame) => frame.includes(questionForm.title) && frame.includes("Staging"))
  setup.mockInput.pressKey("1")
  await replyReceived.promise
  await setup.waitForFrame((frame) => !frame.includes(questionForm.title))

  expect(requests).toEqual([
    {
      method: "POST",
      pathname: `/api/session/${fixtureSession.id}/form/${questionForm.id}/reply`,
      body: { answer: { target: "staging" } },
    },
  ])
})

test("external-only form mounts and cancels", async () => {
  await using state = await tmpdir()
  const cancels: Array<{ method: string; pathname: string }> = []
  const cancelReceived = Promise.withResolvers<void>()
  await using setup = await openSessionApp(state.path, {
    onCancel: (url, request) => {
      cancels.push({ method: request.method, pathname: url.pathname })
      cancelReceived.resolve()
      return new Response(null, { status: 204 })
    },
  })

  emitFormCreated(setup.events, externalForm)
  await setup.waitForFrame((frame) => frame.includes("Authorize access") && frame.includes("https://example.com"))
  setup.mockInput.pressEscape()
  await cancelReceived.promise
  await setup.waitForFrame((frame) => !frame.includes("https://example.com"))

  expect(cancels).toEqual([
    {
      method: "DELETE",
      pathname: `/api/session/${fixtureSession.id}/form/${externalForm.id}`,
    },
  ])
})

test("second reply after settlement degrades gracefully", async () => {
  const probe = await mountDataProbe((url, request) => {
    if (request.method === "POST" && url.pathname === `/api/session/${fixtureSession.id}/form/${questionForm.id}/reply`) {
      return json(
        {
          _tag: "FormAlreadySettledError",
          id: questionForm.id,
          message: `Form already settled: ${questionForm.id}`,
        },
        { status: 409 },
      )
    }
    return undefined
  })
  try {
    emitFormCreated(probe.events, questionForm)
    await wait(() => probe.data.session.form.list(fixtureSession.id)?.length === 1)
    await expect(
      probe.data.session.form.reply({
        sessionID: fixtureSession.id,
        formID: questionForm.id,
        answer: { target: "staging" },
      }),
    ).resolves.toBeUndefined()
    await wait(() => probe.data.session.form.list(fixtureSession.id)?.length === 0)
  } finally {
    probe.dispose()
  }

  await using state = await tmpdir()
  const unhandled: unknown[] = []
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason)
  }
  process.on("unhandledRejection", onUnhandled)
  const firstReply = Promise.withResolvers<void>()
  const twoReplies = Promise.withResolvers<void>()
  const replyStatuses: number[] = []
  try {
    await using setup = await openSessionApp(state.path, {
      onReply: async () => {
        const index = replyStatuses.length
        replyStatuses.push(index === 0 ? 204 : 409)
        if (replyStatuses.length === 2) twoReplies.resolve()
        if (index === 0) {
          await firstReply.promise
          return new Response(null, { status: 204 })
        }
        return json(
          {
            _tag: "FormAlreadySettledError",
            id: questionForm.id,
            message: `Form already settled: ${questionForm.id}`,
          },
          { status: 409 },
        )
      },
    })

    emitFormCreated(setup.events, questionForm)
    await setup.waitForFrame((frame) => frame.includes(questionForm.title) && frame.includes("Staging"))
    setup.mockInput.pressEnter()
    setup.mockInput.pressEnter()
    await twoReplies.promise
    firstReply.resolve()
    await setup.waitForFrame((frame) => !frame.includes(questionForm.title))
    await setup.renderOnce()

    expect(replyStatuses).toEqual([204, 409])
    expect(unhandled).toEqual([])
    expect(setup.captureCharFrame()).toContain(fixtureSession.title)
    expect(setup.captureCharFrame()).not.toContain("Form already settled")
  } finally {
    firstReply.resolve()
    process.off("unhandledRejection", onUnhandled)
  }
})

test("global-sentinel form is untouched by session-scoped store writes", async () => {
  const globalForm: FormInfo = {
    id: "frm_global",
    sessionID: "global",
    title: "Global MCP elicitation",
    fields: [{ key: "choice", type: "boolean" }],
  }
  const syncedForm: FormInfo = {
    id: "frm_synced",
    sessionID: fixtureSession.id,
    title: "Synced session form",
    fields: [{ key: "choice", type: "boolean" }],
  }
  const probe = await mountDataProbe((url, request) => {
    if (request.method === "GET" && url.pathname === `/api/session/${fixtureSession.id}/form`) {
      return json({ data: [syncedForm] })
    }
    if (request.method === "POST" && url.pathname === `/api/session/${fixtureSession.id}/form/${syncedForm.id}/reply`) {
      return new Response(null, { status: 204 })
    }
    return undefined
  })
  try {
    emitFormCreated(probe.events, globalForm)
    await wait(() => probe.data.session.form.list("global", fixtureLocation)?.[0]?.id === globalForm.id)

    emitFormCreated(probe.events, questionForm)
    await wait(() => probe.data.session.form.list(fixtureSession.id)?.[0]?.id === questionForm.id)

    await probe.data.session.form.sync(fixtureSession.id)
    await wait(() => probe.data.session.form.list(fixtureSession.id)?.some((form) => form.id === syncedForm.id) === true)

    await probe.data.session.form.reply({
      sessionID: fixtureSession.id,
      formID: syncedForm.id,
      answer: { choice: true },
    })
    probe.events.emit({
      id: "evt_cancelled_frm_1",
      created: 20,
      location: fixtureLocation,
      type: "form.cancelled",
      data: { sessionID: fixtureSession.id, id: questionForm.id },
    })
    await wait(() => probe.data.session.form.list(fixtureSession.id)?.length === 0)

    expect(probe.data.session.form.list("global", fixtureLocation)?.map((form) => form.id)).toEqual([globalForm.id])
    expect(probe.data.session.form.list(fixtureSession.id)?.some((form) => form.id === globalForm.id)).toBe(false)
  } finally {
    probe.dispose()
  }
})

function emitLocationlessFormCreated(events: ReturnType<typeof createEventStream>, form: FormInfo) {
  events.emit({
    id: `evt_created_noloc_${form.id}`,
    created: 10,
    type: "form.created",
    data: { form },
  })
}

test("locationless form.created mounts FormPrompt in the session route", async () => {
  const probe = await mountDataProbe()
  try {
    emitLocationlessFormCreated(probe.events, questionForm)
    await wait(() => probe.data.session.form.list(fixtureSession.id)?.some((form) => form.id === questionForm.id) === true)
    expect(probe.data.session.form.list(fixtureSession.id)?.map((form) => form.id)).toEqual([questionForm.id])
    expect(probe.data.session.form.list(fixtureSession.id)?.[0]?.location).toBeUndefined()
  } finally {
    probe.dispose()
  }

  await using state = await tmpdir()
  const replies: Array<{ method: string; pathname: string; body: unknown }> = []
  const replySent = Promise.withResolvers<void>()
  await using setup = await openSessionApp(state.path, {
    onReply: async (url, request) => {
      replies.push({ method: request.method, pathname: url.pathname, body: await request.json() })
      replySent.resolve()
      return new Response(null, { status: 204 })
    },
  })

  emitLocationlessFormCreated(setup.events, questionForm)
  await setup.waitForFrame((frame) => frame.includes(questionForm.title) && frame.includes("Staging"))
  expect(setup.captureCharFrame()).toContain(questionForm.title)

  setup.mockInput.pressEnter()
  await replySent.promise
  await setup.waitForFrame((frame) => !frame.includes(questionForm.title))
  expect(replies).toEqual([
    {
      method: "POST",
      pathname: `/api/session/${fixtureSession.id}/form/${questionForm.id}/reply`,
      body: { answer: { target: "staging" } },
    },
  ])
})

test("locationless reply and cancel settle the form", async () => {
  const probe = await mountDataProbe()
  try {
    emitLocationlessFormCreated(probe.events, questionForm)
    await wait(() => probe.data.session.form.list(fixtureSession.id)?.some((form) => form.id === questionForm.id) === true)
    probe.events.emit({
      id: "evt_replied_noloc_frm_1",
      created: 15,
      type: "form.replied",
      data: { sessionID: fixtureSession.id, id: questionForm.id, answer: { target: "staging" } },
    })
    await wait(() => probe.data.session.form.list(fixtureSession.id)?.length === 0)

    emitLocationlessFormCreated(probe.events, externalForm)
    await wait(() => probe.data.session.form.list(fixtureSession.id)?.some((form) => form.id === externalForm.id) === true)
    probe.events.emit({
      id: "evt_cancelled_noloc_frm_ext",
      created: 20,
      type: "form.cancelled",
      data: { sessionID: fixtureSession.id, id: externalForm.id },
    })
    await wait(() => probe.data.session.form.list(fixtureSession.id)?.length === 0)
  } finally {
    probe.dispose()
  }

  await using state = await tmpdir()
  await using setup = await openSessionApp(state.path)

  emitLocationlessFormCreated(setup.events, questionForm)
  await setup.waitForFrame((frame) => frame.includes(questionForm.title) && frame.includes("Staging"))
  setup.events.emit({
    id: "evt_cancelled_noloc_frm_1",
    created: 25,
    type: "form.cancelled",
    data: { sessionID: fixtureSession.id, id: questionForm.id },
  })
  await setup.waitForFrame((frame) => !frame.includes(questionForm.title))
  expect(setup.captureCharFrame()).toContain(fixtureSession.title)
})

test("locationless global form lands on the default location", async () => {
  const globalForm: FormInfo = {
    id: "frm_global_noloc",
    sessionID: "global",
    title: "Locationless global MCP elicitation",
    fields: [{ key: "choice", type: "boolean" }],
  }
  const probe = await mountDataProbe()
  try {
    emitLocationlessFormCreated(probe.events, globalForm)
    await wait(() => probe.data.session.form.list("global", fixtureLocation)?.[0]?.id === globalForm.id)
    expect(probe.data.session.form.list("global", fixtureLocation)?.map((form) => form.id)).toEqual([globalForm.id])
    expect(probe.data.session.form.list("global", { directory: "/other" })).toEqual([])
  } finally {
    probe.dispose()
  }
})
