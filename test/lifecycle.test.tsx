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
