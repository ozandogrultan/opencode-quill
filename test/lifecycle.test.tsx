import { expect, spyOn, test } from "bun:test"
import { RGBA, type TextareaRenderable } from "@opentui/core"
import { createTestRenderer } from "@opentui/core/testing"
import { render, type JSX } from "@opentui/solid"
import { createSignal, Show } from "solid-js"
import { createStore, produce } from "solid-js/store"
import type { KeymapLayer } from "@opencode/plugin/tui/context"
import { PersonalModel, type Snapshot } from "../src/predictor"
import plugin from "../src/tui"
import { usageTotal, type UsageCounts } from "../src/usage"

test("mounted footer slots switch route ghosts, dispose on unmount, and release stale key capture", async () => {
  const testing = await createTestRenderer({ width: 60, height: 14 })
  const [route, setRoute] = createSignal("home")
  const [mounted, setMounted] = createSignal(true)
  const model = new PersonalModel()
  model.observe(Array.from({ length: 20 }, (_, index) => ({ id: `fixture:${index}`, text: index < 12 ? "please complete" : "please compare" })))
  const [learning, setLearning] = createStore({ snapshot: model.snapshot() })
  const [settings, setSettings] = createStore({ enabled: true })
  const [usage, setUsage] = createStore<{ since: number | null; counts: UsageCounts }>({ since: null, counts: {} })
  const notices: string[] = []
  const layers: (() => KeymapLayer)[] = []
  let footer!: (input: { sessionID?: string; mode: "normal"; showDetails: boolean }) => JSX.Element
  let home!: TextareaRenderable
  let session!: TextareaRenderable
  const removed = spyOn(testing.renderer, "removePostProcessFn")
  const light = RGBA.fromHex("#dddddd")
  const dark = RGBA.fromHex("#222222")
  const shortcuts: Record<string, string[]> = { "quill.summon": ["⌃Y"], "quill.accept": ["Tab"], "quill.dismiss": ["Esc"] }
  const context = {
    options: {},
    theme: { text: { base: light, muted: RGBA.fromHex("#888888"), selection: dark }, background: { raised: { base: dark }, selection: light } },
    storage: { store: (key: string) => key === "settings"
      ? [settings, async (mutate: (draft: { enabled: boolean }) => void) => { setSettings(produce(mutate)) }]
      : key === "usage" ? [usage, async (mutate: (draft: typeof usage) => void) => { setUsage(produce(mutate)) }]
      : [learning, async (mutate: (draft: { snapshot: Snapshot }) => void) => { setLearning(produce(mutate)) }] },
    data: { session: { list: () => [], message: { sync: async () => {}, list: () => [] } }, on: () => () => {} },
    ui: {
      router: { current: () => route() === "home" ? { type: "home" } : { type: "session", sessionID: route() } },
      toast: { show: ({ message }: { message: string }) => { notices.push(message) } },
      slot: (registration: { render: typeof footer }) => { footer = registration.render; return () => {} },
    },
    keymap: { mode: { current: () => "base" }, shortcuts: (id: string) => shortcuts[id] ?? [], layer: (factory: () => KeymapLayer) => { layers.push(factory) } },
    renderer: testing.renderer,
  } as unknown as Parameters<typeof plugin.setup>[0]
  let dispose = await plugin.setup(context)
  const Composer = (props: { sessionID?: string; editor: (editor: TextareaRenderable) => void }) => <box height={7} paddingTop={4}>
    <textarea ref={(editor) => {
      Object.defineProperty(editor, "getClipboardText", { value: () => "", configurable: true })
      props.editor(editor)
    }} width={60} height={2} />
    <box height={1}>{footer({ sessionID: props.sessionID, mode: "normal", showDetails: false })}</box>
  </box>
  const commands = () => layers.flatMap((layer) => layer().commands ?? [])
  const accept = () => commands().find((command) => command.id === "quill.accept")!
  const quill = (input: string) => commands().find((command) => command.id === "quill.toggle")!.run?.(input)
  const summon = () => commands().find((command) => command.id === "quill.summon")!
  const down = () => commands().find((command) => command.bind === "down")!
  const enabled = () => { const value = accept().enabled; return typeof value === "function" ? value() : value }
  const frame = async () => { await new Promise<void>((resolve) => setImmediate(resolve)); await testing.renderOnce() }
  try {
    await render(() => <box>
      <Composer editor={(editor) => { home = editor }} />
      <Show when={mounted()}><Composer sessionID="session" editor={(editor) => { session = editor }} /></Show>
    </box>, testing.renderer)
    home.setText("please comp")
    home.gotoBufferEnd()
    home.focus()
    await frame()
    expect(enabled(), "home suggestion").toBe(true)
    expect(home.plainText).toBe("please comp")
    expect(testing.captureCharFrame()).toContain("please complete  1/2")
    expect(summon().bind).toBeUndefined()
    expect(down().run()).toBe(false)
    expect(summon().run()).toBeUndefined()
    await frame()
    expect(testing.captureCharFrame()).toContain("› complete")
    expect(down().run()).toBeUndefined()
    await frame()
    expect(testing.captureCharFrame()).toContain("› compare")
    const before = removed.mock.calls.length
    session.setText("please comp")
    session.gotoBufferEnd()
    session.focus()
    setRoute("session")
    await frame()
    expect(removed.mock.calls.length).toBeGreaterThan(before)
    expect(enabled(), "session suggestion").toBe(true)
    expect(down().run()).toBe(false)
    expect(testing.captureCharFrame()).not.toContain("› compare")
    await accept().run?.()
    expect(session.plainText).not.toBe("please comp")
    expect(home.plainText).toBe("please comp")
    setMounted(false)
    await frame()
    expect(session.isDestroyed).toBe(true)
    expect(enabled()).toBe(false)
    expect(await accept().run?.()).toBe(false)
    home.focus()
    setRoute("home")
    await frame()
    expect(enabled(), "home rebound suggestion").toBe(true)
    home.setText("please zorbl")
    home.gotoBufferEnd()
    await quill("add Zorblax")
    await frame()
    expect(testing.captureCharFrame()).toContain("Zorblax")
    await quill("ignore zorblax")
    expect(await accept().run?.()).toBe(false)
    await frame()
    expect(enabled()).toBe(false)
    await quill("unignore zorblax")
    await quill("private on")
    await frame()
    expect(enabled()).toBe(true)
    await quill("stats")
    const stats = notices.at(-1)
    expect(stats).toContain("1 accepted")
    await accept().run?.()
    expect(home.plainText).toBe("please Zorblax")
    await quill("stats")
    expect(notices.at(-1)).toBe(stats)
    await quill("private off")
    home.setText("please comp")
    home.gotoBufferEnd()
    await frame()
    expect(enabled()).toBe(true)
    await dispose?.()
    dispose = undefined
    expect(enabled()).toBe(false)
    expect(await accept().run?.()).toBe(false)
    expect(home.plainText).toBe("please comp")
    expect(usage.since).toEqual(expect.any(Number))
    expect(usageTotal(usage.counts).accepted).toBe(1)
    expect(Object.values(usage.counts).every((entry) => Object.values(entry).every(Number.isFinite))).toBe(true)
  } finally {
    await dispose?.()
    removed.mockRestore()
    testing.renderer.destroy()
  }
})

test("mounted phrase suggestions require Tab in acceptKeys", async () => {
  const run = async (options: Record<string, unknown>, check: (state: { frame: string; editor: TextareaRenderable; accept: NonNullable<KeymapLayer["commands"]>[number]; acceptPhrase: NonNullable<KeymapLayer["commands"]>[number] | undefined }) => Promise<void>) => {
    const testing = await createTestRenderer({ width: 60, height: 14 })
    const model = new PersonalModel()
    model.observe(Array.from({ length: 6 }, (_, index) => ({ id: `p${index}`, text: "please run the tests today" })))
    const [learning, setLearning] = createStore({ snapshot: model.snapshot() })
    const [shell, setShell] = createStore({ snapshot: model.snapshot() })
    const [settings] = createStore({ enabled: true })
    const layers: (() => KeymapLayer)[] = []
    let footer!: (input: { sessionID?: string; mode: "normal"; showDetails: boolean }) => JSX.Element
    let editor!: TextareaRenderable
    const light = RGBA.fromHex("#dddddd")
    const dark = RGBA.fromHex("#222222")
    const context = {
      options,
      theme: { text: { base: light, muted: RGBA.fromHex("#888888"), selection: dark }, background: { raised: { base: dark }, selection: light } },
      storage: { store: (key: string) =>
        key === "settings" ? [settings, async () => {}]
        : key === "shell" ? [shell, async (mutate: (draft: { snapshot: Snapshot }) => void) => { setShell(produce(mutate)) }]
        : [learning, async (mutate: (draft: { snapshot: Snapshot }) => void) => { setLearning(produce(mutate)) }] },
      data: { session: { list: () => [], message: { sync: async () => {}, list: () => [] } }, on: () => () => {} },
      ui: {
        router: { current: () => ({ type: "home" }) },
        toast: { show: () => {} },
        slot: (registration: { render: typeof footer }) => { footer = registration.render; return () => {} },
      },
      keymap: {
        mode: { current: () => "base" },
        shortcuts: (id: string) => ({ "quill.accept": ["Tab"], "quill.acceptPhrase": ["Tab"] } as Record<string, string[]>)[id] ?? [],
        layer: (factory: () => KeymapLayer) => { layers.push(factory) },
      },
      renderer: testing.renderer,
    } as unknown as Parameters<typeof plugin.setup>[0]
    const dispose = await plugin.setup(context)
    const Composer = () => <box height={7} paddingTop={4}>
      <textarea ref={(node) => {
        Object.defineProperty(node, "getClipboardText", { value: () => "", configurable: true })
        editor = node
      }} width={60} height={2} />
      <box height={1}>{footer({ mode: "normal", showDetails: false })}</box>
    </box>
    try {
      await render(() => <Composer />, testing.renderer)
      editor.setText("please ru")
      editor.gotoBufferEnd()
      editor.focus()
      await new Promise<void>((resolve) => setImmediate(resolve))
      await testing.renderOnce()
      const commands = layers.flatMap((layer) => layer().commands ?? [])
      const accept = commands.find((command) => command.id === "quill.accept")!
      const acceptPhrase = commands.find((command) => command.id === "quill.acceptPhrase")
      await check({ frame: testing.captureCharFrame(), editor, accept, acceptPhrase })
    } finally {
      await dispose?.()
      testing.renderer.destroy()
    }
  }
  await run({ completePhrases: true, acceptKeys: ["right"] }, async ({ frame, editor, accept, acceptPhrase }) => {
    expect(frame).toContain("please run")
    expect(frame).not.toContain("run the tests")
    expect(acceptPhrase).toBeUndefined()
    expect(await accept.run?.()).toBeUndefined()
    expect(editor.plainText).toBe("please run")
  })
  await run({ completePhrases: true }, async ({ frame, editor, accept, acceptPhrase }) => {
    expect(frame).toContain("run the tests")
    expect(accept.bind).toBe("right")
    expect(acceptPhrase?.bind).toBe("tab")
    expect(await acceptPhrase?.run?.()).toBeUndefined()
    expect(editor.plainText).toBe("please run the tests")
  })
})

test("prompts repeated in saved sessions that are not open complete with Tab only when enabled", async () => {
  for (const completePrompts of [true, false]) {
    const testing = await createTestRenderer({ width: 60, height: 14 })
    const [learning, setLearning] = createStore({ snapshot: new PersonalModel().snapshot() })
    const [shell, setShell] = createStore({ snapshot: new PersonalModel().snapshot() })
    const [usage, setUsage] = createStore<{ since: number | null; counts: UsageCounts }>({ since: null, counts: {} })
    const [settings] = createStore({ enabled: true })
    const layers: (() => KeymapLayer)[] = []
    let footer!: (input: { sessionID?: string; mode: "normal"; showDetails: boolean }) => JSX.Element
    let editor!: TextareaRenderable
    const light = RGBA.fromHex("#dddddd")
    const dark = RGBA.fromHex("#222222")
    let requests = 0
    const messages = [1, 2].map((id) => ({ type: "user", id: String(id), text: "Summarize zorblax and quuxify everything", time: { created: id } }))
    const context = {
      options: { completePrompts },
      theme: { text: { base: light, muted: RGBA.fromHex("#888888"), selection: dark }, background: { raised: { base: dark }, selection: light } },
      storage: { store: (key: string) =>
        key === "settings" ? [settings, async () => {}]
        : key === "usage" ? [usage, async (mutate: (draft: typeof usage) => void) => { setUsage(produce(mutate)) }]
        : key === "shell" ? [shell, async (mutate: (draft: { snapshot: Snapshot }) => void) => { setShell(produce(mutate)) }]
        : [learning, async (mutate: (draft: { snapshot: Snapshot }) => void) => { setLearning(produce(mutate)) }] },
      data: { session: { list: () => [], message: { sync: async () => {}, list: () => [] } }, on: () => () => {} },
      client: { session: { list: async () => ({ data: [{ id: "old" }, { id: "broken" }] }) }, message: { list: async ({ sessionID }: { sessionID: string }) => {
        requests++
        if (sessionID === "broken") throw new Error("unavailable")
        return { data: messages }
      } } },
      ui: { router: { current: () => ({ type: "home" }) }, toast: { show: () => {} }, slot: (registration: { render: typeof footer }) => { footer = registration.render; return () => {} } },
      keymap: { mode: { current: () => "base" }, shortcuts: () => [], layer: (factory: () => KeymapLayer) => { layers.push(factory) } },
      renderer: testing.renderer,
    } as unknown as Parameters<typeof plugin.setup>[0]
    const dispose = await plugin.setup(context)
    try {
      await render(() => <box height={7} paddingTop={4}>
        <textarea ref={(node) => {
          Object.defineProperty(node, "getClipboardText", { value: () => "", configurable: true })
          editor = node
        }} width={60} height={2} />
        <box height={1}>{footer({ mode: "normal", showDetails: false })}</box>
      </box>, testing.renderer)
      editor.setText("summ")
      editor.gotoBufferEnd()
      editor.focus()
      for (let index = 0; index < 3; index++) {
        await new Promise<void>((resolve) => setImmediate(resolve))
        await testing.renderOnce()
      }
      expect(testing.captureCharFrame().includes("summarize zorblax and quuxify everything")).toBe(completePrompts)
      const tab = layers.flatMap((layer) => layer().commands ?? []).find((command) => command.id === "quill.acceptPhrase")
      expect(!!tab).toBe(completePrompts)
      expect(requests).toBe(completePrompts ? 2 : 0)
      if (tab) {
        await tab.run?.()
        expect(editor.plainText).toBe("summarize zorblax and quuxify everything")
      }
    } finally {
      await dispose?.()
      testing.renderer.destroy()
    }
  }
})

async function mountQuill(options: Record<string, unknown>, client: { session: { list: () => Promise<any> }; message: { list: (args: any) => Promise<any> } }, rejectUsage = 0, usageSetter?: (mutate: (draft: any) => void, apply: (mutate: (draft: any) => void) => void) => Promise<void>) {
  const testing = await createTestRenderer({ width: 70, height: 16 })
  const [learning, setLearning] = createStore({ snapshot: new PersonalModel().snapshot() as Snapshot })
  const [shell, setShell] = createStore({ snapshot: new PersonalModel().snapshot() as Snapshot })
  const [usage, setUsage] = createStore<{ since: number | null; counts: UsageCounts }>({ since: null, counts: {} })
  const [settings, setSettings] = createStore({ enabled: true })
  const layers: (() => KeymapLayer)[] = []
  let footer!: (input: { sessionID?: string; mode: "normal"; showDetails: boolean }) => JSX.Element
  let editor!: TextareaRenderable
  const notices: string[] = []
  const listeners = new Map<string, (event: any) => void>()
  let failures = rejectUsage
  const light = RGBA.fromHex("#dddddd")
  const dark = RGBA.fromHex("#222222")
  const context = {
    options,
    theme: { text: { base: light, muted: RGBA.fromHex("#888888"), selection: dark }, background: { raised: { base: dark }, selection: light } },
    storage: { store: (key: string) =>
      key === "settings" ? [settings, async (mutate: (draft: any) => void) => setSettings(produce(mutate))]
      : key === "usage" ? [usage, async (mutate: (draft: typeof usage) => void) => {
          if (usageSetter) return usageSetter(mutate, (next) => setUsage(produce(next)))
          if (failures > 0) {
            failures--
            throw new Error("disk full")
          }
          setUsage(produce(mutate))
        }]
      : key === "shell" ? [shell, async (mutate: (draft: { snapshot: Snapshot }) => void) => { setShell(produce(mutate)) }]
      : [learning, async (mutate: (draft: { snapshot: Snapshot }) => void) => { setLearning(produce(mutate)) }] },
    data: {
      session: { list: () => [], message: { sync: async () => {}, list: () => [] } },
      on: (name: string, listener: (event: any) => void) => { listeners.set(name, listener); return () => {} },
    },
    client,
    ui: {
      router: { current: () => ({ type: "home" }) },
      toast: { show: ({ message }: { message: string }) => { notices.push(message) } },
      slot: (registration: { render: typeof footer }) => { footer = registration.render; return () => {} },
    },
    keymap: { mode: { current: () => "base" }, shortcuts: () => [], layer: (factory: () => KeymapLayer) => { layers.push(factory) } },
    renderer: testing.renderer,
  } as unknown as Parameters<typeof plugin.setup>[0]
  const dispose = await plugin.setup(context)
  await render(() => <box height={7} paddingTop={4}>
    <textarea ref={(node) => {
      Object.defineProperty(node, "getClipboardText", { value: () => "", configurable: true })
      editor = node
    }} width={70} height={2} />
    <box height={1}>{footer({ mode: "normal", showDetails: false })}</box>
  </box>, testing.renderer)
  const commands = () => layers.flatMap((layer) => layer().commands ?? [])
  const frame = async (count = 3) => {
    for (let index = 0; index < count; index++) {
      await new Promise<void>((resolve) => setImmediate(resolve))
      await testing.renderOnce()
    }
  }
  return {
    testing, editor, learning, setLearning, usage, setUsage, notices, listeners, commands, frame,
    refuseUsage: (count: number) => { failures = count },
    run: (id: string, input?: string) => commands().find((command) => command.id === id)?.run?.(input),
    cleanup: async () => { await dispose?.(); testing.renderer.destroy() },
  }
}

test("forgetting a word while saved prompts are still loading keeps it hidden", async () => {
  const release = Promise.withResolvers<void>()
  const requested = Promise.withResolvers<void>()
  const fixture = await mountQuill({ completePrompts: true }, {
    session: { list: async () => ({ data: [{ id: "saved" }] }) },
    message: { list: async () => {
      requested.resolve()
      await release.promise
      return { data: [1, 2].map((id) => ({ type: "user", id: String(id), text: "zorblax quuxify everything", time: { created: id } })) }
    } },
  })
  try {
    await requested.promise
    await fixture.frame(1)
    await fixture.run("quill.toggle", "forget zorblax")
    release.resolve()
    await fixture.frame(5)
    fixture.editor.setText("zorb")
    fixture.editor.gotoBufferEnd()
    fixture.editor.focus()
    await fixture.frame(3)
    expect(fixture.testing.captureCharFrame()).not.toContain("zorblax quuxify everything")
  } finally { await fixture.cleanup() }
})

test("clearing learned history from another window hides full prompts", async () => {
  const fixture = await mountQuill({ completePrompts: true }, {
    session: { list: async () => ({ data: [{ id: "saved" }] }) },
    message: { list: async () => ({ data: [1, 2].map((id) => ({ type: "user", id: String(id), text: "zorblax quuxify everything", time: { created: id } })) }) },
  })
  try {
    fixture.editor.setText("zorb")
    fixture.editor.gotoBufferEnd()
    fixture.editor.focus()
    await fixture.frame(5)
    expect(fixture.testing.captureCharFrame()).toContain("zorblax quuxify everything")
    fixture.setLearning(produce((draft: { snapshot: Snapshot }) => { draft.snapshot = { ...draft.snapshot, clearedAt: Date.now() + 10 } }))
    await fixture.frame(3)
    expect(fixture.testing.captureCharFrame()).not.toContain("zorblax quuxify everything")
  } finally { await fixture.cleanup() }
})

test("failed usage writes keep counts for retry instead of losing them", async () => {
  const fixture = await mountQuill({}, {
    session: { list: async () => ({ data: [] }) },
    message: { list: async () => ({ data: [] }) },
  }, 1)
  try {
    fixture.editor.setText("please che")
    fixture.editor.gotoBufferEnd()
    fixture.editor.focus()
    await fixture.frame(3)
    expect(fixture.testing.captureCharFrame()).toContain("please check")
    await fixture.run("quill.accept")
    fixture.listeners.get("session.execution.started")?.({ data: { sessionID: "missing" } })
    await fixture.frame(3)
    expect(fixture.notices.some((message) => message.includes("Usage counts could not be saved"))).toBe(true)
    expect(usageTotal(fixture.usage.counts).accepted).toBe(0)
    fixture.listeners.get("session.execution.started")?.({ data: { sessionID: "missing" } })
    await fixture.frame(5)
    expect(usageTotal(fixture.usage.counts).accepted).toBe(1)
    expect(fixture.notices.filter((message) => message.includes("Usage counts could not be saved")).length).toBe(1)
  } finally { await fixture.cleanup() }
})

test("a rejected usage reset keeps counts and reports the failure", async () => {
  const fixture = await mountQuill({}, {
    session: { list: async () => ({ data: [] }) },
    message: { list: async () => ({ data: [] }) },
  })
  try {
    fixture.editor.setText("please che")
    fixture.editor.gotoBufferEnd()
    fixture.editor.focus()
    await fixture.frame(3)
    await fixture.run("quill.accept")
    fixture.listeners.get("session.execution.started")?.({ data: { sessionID: "missing" } })
    await fixture.frame(3)
    expect(usageTotal(fixture.usage.counts).accepted).toBe(1)
    fixture.refuseUsage(1)
    await fixture.run("quill.toggle", "clear")
    await fixture.frame(2)
    expect(fixture.notices.at(-1)).toContain("Usage counts could not be reset")
    expect(fixture.notices.at(-1)).not.toContain("history cleared")
    expect(usageTotal(fixture.usage.counts).accepted).toBe(1)
    await fixture.run("quill.toggle", "clear")
    await fixture.frame(2)
    expect(fixture.notices.at(-1)).toBe("Word autocomplete history cleared")
    expect(usageTotal(fixture.usage.counts).accepted).toBe(0)
  } finally { await fixture.cleanup() }
})

test("a clear synced from another window discards pending usage counts", async () => {
  const fixture = await mountQuill({}, {
    session: { list: async () => ({ data: [] }) },
    message: { list: async () => ({ data: [] }) },
  })
  try {
    fixture.editor.setText("please che")
    fixture.editor.gotoBufferEnd()
    fixture.editor.focus()
    await fixture.frame(3)
    await fixture.run("quill.accept")
    expect(usageTotal(fixture.usage.counts).accepted).toBe(0)
    fixture.setUsage(produce((draft: { since: number | null; counts: UsageCounts; resets?: number }) => { draft.since = null; draft.counts = {}; draft.resets = 1 }))
    await fixture.frame(2)
    fixture.listeners.get("session.execution.started")?.({ data: { sessionID: "missing" } })
    await fixture.frame(3)
    expect(usageTotal(fixture.usage.counts).accepted).toBe(0)
  } finally { await fixture.cleanup() }
})

test("a clear synced from another window stops pending saved-prompt loading", async () => {
  const gate = Promise.withResolvers<void>()
  let requests = 0
  const fixture = await mountQuill({ completePrompts: true }, {
    session: { list: async () => ({ data: Array.from({ length: 25 }, (_, index) => ({ id: `s${index}` })) }) },
    message: { list: async () => {
      requests++
      await gate.promise
      return { data: [{ type: "user", id: "1", text: "zorblax quuxify everything", time: { created: 1 } }] }
    } },
  })
  try {
    await fixture.frame(2)
    expect(requests).toBe(10)
    fixture.setLearning(produce((draft: { snapshot: Snapshot }) => { draft.snapshot = { ...draft.snapshot, clearedAt: Date.now() + 10 } }))
    await fixture.frame(1)
    gate.resolve()
    await fixture.frame(3)
    expect(requests).toBe(10)
  } finally { await fixture.cleanup() }
})


test("an in-flight usage save racing a failed reset is not double-counted", async () => {
  type Call = { apply: () => void; resolve: () => void; reject: (error: Error) => void }
  const calls: Call[] = []
  const fixture = await mountQuill({}, {
    session: { list: async () => ({ data: [] }) },
    message: { list: async () => ({ data: [] }) },
  }, 0, (mutate, apply) => new Promise<void>((resolve, reject) => {
    calls.push({ apply: () => apply(mutate), resolve, reject })
  }))
  const waitFor = async (count: number) => {
    for (let index = 0; index < 100 && calls.length < count; index++) await new Promise<void>((resolve) => setImmediate(resolve))
    expect(calls.length).toBeGreaterThanOrEqual(count)
  }
  try {
    fixture.editor.setText("please che")
    fixture.editor.gotoBufferEnd()
    fixture.editor.focus()
    await fixture.frame(3)
    await fixture.run("quill.accept")
    fixture.listeners.get("session.execution.started")?.({ data: { sessionID: "missing" } })
    await waitFor(1)
    const clearing = fixture.run("quill.toggle", "clear")
    await fixture.frame(1)
    calls[0]!.apply()
    calls[0]!.resolve()
    await waitFor(2)
    calls[1]!.reject(new Error("disk full"))
    await clearing
    await fixture.frame(2)
    expect(fixture.notices.some((message) => message.includes("Usage counts could not be reset"))).toBe(true)
    fixture.listeners.get("session.execution.started")?.({ data: { sessionID: "missing" } })
    await waitFor(3)
    calls[2]!.apply()
    calls[2]!.resolve()
    await fixture.frame(3)
    expect(usageTotal(fixture.usage.counts).accepted).toBe(1)
  } finally { await fixture.cleanup() }
})

test("a deferred usage save after a synced clear does not restore counts", async () => {
  type Call = { apply: () => void; resolve: () => void; reject: (error: Error) => void }
  const calls: Call[] = []
  const fixture = await mountQuill({}, {
    session: { list: async () => ({ data: [] }) },
    message: { list: async () => ({ data: [] }) },
  }, 0, (mutate, apply) => new Promise<void>((resolve, reject) => {
    calls.push({ apply: () => apply(mutate), resolve, reject })
  }))
  try {
    fixture.editor.setText("please che")
    fixture.editor.gotoBufferEnd()
    fixture.editor.focus()
    await fixture.frame(3)
    await fixture.run("quill.accept")
    fixture.listeners.get("session.execution.started")?.({ data: { sessionID: "missing" } })
    for (let index = 0; index < 100 && calls.length < 1; index++) await new Promise<void>((resolve) => setImmediate(resolve))
    expect(calls.length).toBe(1)
    fixture.setUsage(produce((draft: { since: number | null; counts: UsageCounts; resets?: number }) => { draft.since = null; draft.counts = {}; draft.resets = 1 }))
    await fixture.frame(2)
    calls[0]!.apply()
    calls[0]!.resolve()
    await fixture.frame(3)
    expect(usageTotal(fixture.usage.counts).accepted).toBe(0)
  } finally { await fixture.cleanup() }
})


test("a synced clear during an applied usage write excludes it from this run", async () => {
  const waits: (() => void)[] = []
  const fixture = await mountQuill({}, {
    session: { list: async () => ({ data: [] }) },
    message: { list: async () => ({ data: [] }) },
  }, 0, (mutate, apply) => new Promise<void>((resolve) => {
    apply(mutate)
    waits.push(resolve)
  }))
  try {
    fixture.editor.setText("please che")
    fixture.editor.gotoBufferEnd()
    fixture.editor.focus()
    await fixture.frame(3)
    await fixture.run("quill.accept")
    fixture.listeners.get("session.execution.started")?.({ data: { sessionID: "missing" } })
    await fixture.frame(2)
    expect(usageTotal(fixture.usage.counts).accepted).toBe(1)
    fixture.setUsage(produce((draft: { since: number | null; counts: UsageCounts; resets?: number }) => { draft.since = null; draft.counts = {}; draft.resets = 1 }))
    await fixture.frame(1)
    waits[0]!()
    await fixture.frame(2)
    expect(usageTotal(fixture.usage.counts).accepted).toBe(0)
    await fixture.run("quill.toggle", "stats")
    expect(fixture.notices.at(-1)).toContain("This run: 0 shown, 0 accepted")
  } finally { await fixture.cleanup() }
})

test("a usage reset synced before the learning clear discards pending counts", async () => {
  const fixture = await mountQuill({}, {
    session: { list: async () => ({ data: [] }) },
    message: { list: async () => ({ data: [] }) },
  })
  try {
    fixture.editor.setText("please che")
    fixture.editor.gotoBufferEnd()
    fixture.editor.focus()
    await fixture.frame(3)
    await fixture.run("quill.accept")
    fixture.setUsage(produce((draft: { since: number | null; counts: UsageCounts; resets?: number }) => {
      draft.since = null
      draft.counts = {}
      draft.resets = 1
    }))
    await fixture.run("quill.toggle", "stats")
    await fixture.frame(2)
    expect(usageTotal(fixture.usage.counts).accepted).toBe(0)
    fixture.editor.setText("please che")
    fixture.editor.gotoBufferEnd()
    await fixture.frame(3)
    await fixture.run("quill.accept")
    await fixture.run("quill.toggle", "stats")
    await fixture.frame(2)
    expect(usageTotal(fixture.usage.counts).accepted).toBe(1)
  } finally { await fixture.cleanup() }
})

test("counts recorded after a synced usage reset survive the matching learning clear", async () => {
  const fixture = await mountQuill({}, {
    session: { list: async () => ({ data: [] }) },
    message: { list: async () => ({ data: [] }) },
  })
  try {
    fixture.setUsage(produce((draft: { since: number | null; counts: UsageCounts; resets?: number }) => { draft.resets = 1 }))
    fixture.editor.setText("please che")
    fixture.editor.gotoBufferEnd()
    fixture.editor.focus()
    await fixture.frame(3)
    await fixture.run("quill.accept")
    fixture.setLearning(produce((draft: { snapshot: Snapshot }) => { draft.snapshot = { ...draft.snapshot, clearedAt: Date.now() + 10 } }))
    await fixture.frame(2)
    await fixture.run("quill.toggle", "stats")
    await fixture.frame(2)
    expect(usageTotal(fixture.usage.counts).accepted).toBe(1)
  } finally { await fixture.cleanup() }
})

test("a rolled back reset still accepts a later reset from another window", async () => {
  let rollBack = false
  let undo = () => {}
  const fixture = await mountQuill({}, {
    session: { list: async () => ({ data: [] }) },
    message: { list: async () => ({ data: [] }) },
  }, 0, async (mutate, apply) => {
    apply(mutate)
    if (!rollBack) return
    undo()
    throw new Error("disk full")
  })
  undo = () => fixture.setUsage(produce((draft: { since: number | null; counts: UsageCounts; resets?: number }) => { draft.resets = 0 }))
  try {
    fixture.editor.setText("please che")
    fixture.editor.gotoBufferEnd()
    fixture.editor.focus()
    await fixture.frame(3)
    await fixture.run("quill.accept")
    rollBack = true
    await fixture.run("quill.toggle", "clear")
    await fixture.frame(2)
    expect(fixture.notices.some((message) => message.includes("Usage counts could not be reset"))).toBe(true)
    rollBack = false
    fixture.setUsage(produce((draft: { since: number | null; counts: UsageCounts; resets?: number }) => { draft.resets = 1 }))
    await fixture.run("quill.toggle", "stats")
    await fixture.frame(2)
    expect(usageTotal(fixture.usage.counts).accepted).toBe(0)
  } finally { await fixture.cleanup() }
})
