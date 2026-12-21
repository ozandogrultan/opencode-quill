import { afterEach, expect, mock, spyOn, test } from "bun:test"
import { createStore, produce, unwrap } from "solid-js/store"
import { emptySnapshot, PersonalModel, WordPredictor, type Snapshot } from "../src/predictor"
import plugin from "../src/tui"

type Message = { id: string; type: "user"; text: string; time?: { created: number } } | { id: string; type: "shell"; command: string; time: { created: number } }
type SessionInfo = { id: string; parentID?: string; projectID?: string; time: { updated: number } }
type Layer = { commands?: { id?: string; run?: (input?: string) => unknown }[] }
const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })
const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

type Settings = { enabled: boolean; dictionary?: string[]; ignored?: string[] }

async function setup(sync: (sessionID: string) => Promise<void>, initialMessages: Message[] = [], initialWrite?: Promise<void>, route = "home", sessions: SessionInfo[] = [{ id: "session", time: { updated: 1 } }], initialSnapshot = emptySnapshot(), options: Record<string, unknown> = {}, initialSettings: Settings = { enabled: true }) {
  let messages = initialMessages
  const perSession = new Map<string, Message[]>()
  const writes = { learning: 0, shell: 0 }
  let writeGate = initialWrite
  const [learning, setLearning] = createStore({ snapshot: structuredClone(initialSnapshot) })
  const [shell, setShell] = createStore({ snapshot: structuredClone(initialSnapshot) })
  const [settings, setSettings] = createStore(structuredClone(unwrap(initialSettings)))
  const listeners = new Map<string, (event: { data: { sessionID: string } }) => void>()
  const layers: (() => Layer)[] = []
  const toast = mock(() => {})
  const context = {
    options,
    storage: {
      store: (key: string) => key === "settings"
        ? [settings, async (mutate: (draft: { enabled: boolean }) => void) => { setSettings(produce(mutate)) }]
        : key === "shell"
          ? [shell, async (mutate: (draft: { snapshot: Snapshot }) => void) => { writes.shell++; setShell(produce(mutate)) }]
          : [learning, async (mutate: (draft: { snapshot: Snapshot }) => void) => {
            writes.learning++
            if (writeGate) await writeGate
            setLearning(produce(mutate))
          }],
    },
    data: {
      session: {
        list: () => sessions,
        message: { sync, list: (id: string) => perSession.get(id) ?? messages },
      },
      on: (name: string, listener: (event: { data: { sessionID: string } }) => void) => {
        listeners.set(name, listener)
        return () => { listeners.delete(name) }
      },
    },
    ui: {
      router: { current: () => route === "home" ? { type: "home" } : { type: "session", sessionID: "session" } },
      toast: { show: toast },
      slot: () => () => {},
    },
    keymap: { mode: { current: () => "base" }, layer: (factory: () => Layer) => { layers.push(factory) } },
    renderer: { setFrameCallback: () => {}, removeFrameCallback: () => {} },
  } as unknown as Parameters<typeof plugin.setup>[0]
  const dispose = await plugin.setup(context)
  let disposed = false
  const stop = async () => {
    if (disposed) return
    disposed = true
    await dispose?.()
  }
  cleanups.push(stop)
  return {
    stop,
    learning,
    shell,
    writes,
    settings,
    toast,
    setSessionMessages: (id: string, value: Message[]) => { perSession.set(id, value) },
    setMessages: (value: Message[]) => { messages = value },
    setWriteGate: (value: Promise<void> | undefined) => { writeGate = value },
    emit: (name: string, sessionID = "session") => { listeners.get(name)?.({ data: { sessionID } }) },
    run: async (id: string, input?: string) => {
      const command = layers.flatMap((layer) => layer().commands ?? []).find((command) => command.id === id)
      if (!command?.run) throw new Error(`Missing command: ${id}`)
      await command.run(input)
    },
  }
}

test("project boosts use only permitted prose for the active project and reset on clear", async () => {
  const boosts = spyOn(WordPredictor.prototype, "setBoosts")
  const gate = Promise.withResolvers<void>()
  const sessions = ["session", "same", "other"].map((id) => ({ id, projectID: id === "other" ? "b" : "a", time: { updated: 1 } }))
  try {
    const fixture = await setup(() => gate.promise, [], undefined, "session", sessions, undefined, { boostProject: true })
    for (const { id } of sessions) fixture.setSessionMessages(id, [
      { type: "user", id: "p", text: id, time: { created: 1 } },
      { type: "shell", id: "s", command: "git status", time: { created: 2 } },
    ])
    gate.resolve()
    await settle()
    const words = () => [...boosts.mock.calls.at(-1)![0].keys()].sort()
    expect(words()).toEqual(["same", "session"])
    await fixture.run("quill.toggle", "private on")
    fixture.setSessionMessages("session", [{ type: "user", id: "hidden", text: "hidden", time: { created: Date.now() } }])
    await fixture.run("quill.toggle", "private off")
    await settle()
    expect(words()).toEqual(["same", "session"])
    await fixture.run("quill.toggle", "forget same")
    expect(words()).toEqual(["session"])
    await fixture.run("quill.clear")
    expect(words()).toEqual([])
  } finally {
    boosts.mockRestore()
  }
})

test("project boosts exclude the shared global project and recency boosts track newer permitted prompts", async () => {
  const boosts = spyOn(WordPredictor.prototype, "setBoosts")
  try {
    const globalFixture = await setup(async () => {}, [{ type: "user", id: "p", text: "shared", time: { created: 1 } }], undefined, "session", [
      { id: "session", projectID: "global", time: { updated: 1 } },
    ], undefined, { boostProject: true })
    await settle()
    expect(boosts.mock.calls.at(-1)?.[0].size ?? 0).toBe(0)
    await globalFixture.stop()

    const recentFixture = await setup(async () => {}, [
      { type: "user", id: "old", text: "older", time: { created: 1 } },
      ...Array.from({ length: 16 }, (_, i) => ({ type: "user" as const, id: `m${i}`, text: "newer", time: { created: i + 2 } })),
    ], undefined, "home", undefined, undefined, { boostRecent: true })
    await settle()
    const recentWords = () => [...(boosts.mock.calls.at(-1)?.[0].keys() ?? [])].sort()
    expect(recentWords()).toEqual(["newer"])
    await recentFixture.run("quill.toggle", "private on")
    recentFixture.setMessages([{ type: "user", id: "secret", text: "secret", time: { created: Date.now() } }])
    await recentFixture.run("quill.toggle", "private off")
    await settle()
    expect(recentWords()).toEqual(["newer"])
    await recentFixture.run("quill.clear")
    expect(recentWords()).toEqual([])
  } finally {
    boosts.mockRestore()
  }
})

test("coalesces concurrent session events into one follow-up sync after an empty backfill", async () => {
  const first = Promise.withResolvers<void>()
  const second = Promise.withResolvers<void>()
  let calls = 0
  const sync = mock(() => (++calls === 1 ? first.promise : second.promise))
  const fixture = await setup(sync)
  expect(sync).toHaveBeenCalledTimes(1)
  fixture.emit("session.execution.started")
  fixture.emit("session.inbox.delivered")
  first.resolve()
  await settle()
  expect(sync).toHaveBeenCalledTimes(2)
  fixture.setMessages([{ id: "new", type: "user", text: "please run tests" }])
  second.resolve()
  await settle()
  expect(fixture.learning.snapshot.seen).toEqual(["session:new"])
  expect(sync).toHaveBeenCalledTimes(2)
})

test("deduplicates overlapping startup and route backfills", async () => {
  const pending = Promise.withResolvers<void>()
  const sync = mock(() => pending.promise)
  await setup(sync, [], undefined, "session")
  expect(sync).toHaveBeenCalledTimes(1)
  pending.resolve()
  await settle()
  expect(sync).toHaveBeenCalledTimes(1)
})

test("reopening old sessions after a large JSON restore never replays retained messages", async () => {
  const model = new PersonalModel()
  model.observe(Array.from({ length: 10_005 }, (_, index) => ({ id: `session:${index}`, text: "please complete" })))
  const snapshot: Snapshot = JSON.parse(JSON.stringify(model.snapshot()))
  const fixture = await setup(async () => {}, [{ id: "0", type: "user", text: "please complete" }], undefined, "session", undefined, snapshot)
  await settle()
  expect(fixture.learning.snapshot).toEqual(snapshot)
  fixture.setMessages([
    { id: "0", type: "user", text: "please complete" },
    { id: "new", type: "user", text: "please complete" },
  ])
  fixture.emit("session.inbox.delivered")
  await settle()
  expect(new Map(fixture.learning.snapshot.words).get("please")).toBe(10_006)
  expect(fixture.learning.snapshot.seen).toHaveLength(10_006)
  expect(fixture.learning.snapshot.seen).toContain("session:0")
})

test("new messages go through the model once and repeat events skip it", async () => {
  const observe = spyOn(PersonalModel.prototype, "observe")
  try {
    const fixture = await setup(async () => {}, [{ id: "new", type: "user", text: "please complete" }])
    await settle()
    fixture.emit("session.inbox.delivered")
    await settle()
    expect(observe).toHaveBeenCalledTimes(1)
    expect(fixture.learning.snapshot.seen).toEqual(["session:new"])
  } finally {
    observe.mockRestore()
  }
})

test("overlapping session writes merge IDs into the latest draft without replay or lost learning", async () => {
  const model = new PersonalModel()
  model.observe(Array.from({ length: 8001 }, (_, index) => ({ id: `history:${index}`, text: "please complete" })))
  const write = Promise.withResolvers<void>()
  const fixture = await setup(async () => {}, [{ id: "shared", type: "user", text: "please complete", time: { created: 1 } }], write.promise, "home", [
    { id: "session", time: { updated: 2 } },
    { id: "other", time: { updated: 1 } },
  ], JSON.parse(JSON.stringify(model.snapshot())))
  await settle()
  write.resolve()
  await settle()
  expect(fixture.learning.snapshot.seen).toHaveLength(8003)
  expect(fixture.learning.snapshot.seen).toContain("session:shared")
  expect(fixture.learning.snapshot.seen).toContain("other:shared")
  expect(new Map(fixture.learning.snapshot.words).get("please")).toBe(8003)
  fixture.emit("session.inbox.delivered")
  fixture.emit("session.inbox.delivered", "other")
  await settle()
  expect(new Map(fixture.learning.snapshot.words).get("please")).toBe(8003)
  expect(fixture.learning.snapshot.seen).toHaveLength(8003)
})

test.each(["quill.clear", "quill.toggle"])("%s cancels stale syncs and queued pre-clear events", async (command) => {
  const pending = Promise.withResolvers<void>()
  const sync = mock(() => pending.promise)
  const fixture = await setup(sync, [{ id: "old", type: "user", text: "please run tests" }])
  fixture.emit("session.execution.started")
  await fixture.run(command, command === "quill.toggle" ? "clear" : undefined)
  pending.resolve()
  await settle()
  expect(fixture.learning.snapshot).toEqual({ ...emptySnapshot(), clearedAt: expect.any(Number) })
  expect(sync).toHaveBeenCalledTimes(1)
})

test("clear is not undone by re-learning messages sent before it", async () => {
  const fixture = await setup(async () => {}, [{ id: "old", type: "user", text: "please run tests", time: { created: 1 } }])
  await settle()
  expect(fixture.learning.snapshot.seen).toEqual(["session:old"])
  await fixture.run("quill.clear")
  fixture.emit("session.inbox.delivered")
  await settle()
  expect(fixture.learning.snapshot.seen).toEqual([])
  expect(fixture.learning.snapshot.words).toEqual([])
  fixture.setMessages([
    { id: "old", type: "user", text: "please run tests", time: { created: 1 } },
    { id: "new", type: "user", text: "please run tests", time: { created: Date.now() + 1000 } },
  ])
  fixture.emit("session.inbox.delivered")
  await settle()
  expect(fixture.learning.snapshot.seen).toEqual(["session:new"])
  expect(fixture.learning.snapshot.clearedAt).toBeNumber()
})

test("a snapshot saved before clearedAt existed keeps learning everything", async () => {
  const fixture = await setup(async () => {}, [
    { id: "old", type: "user", text: "please run tests", time: { created: 1 } },
    { id: "undated", type: "user", text: "please run tests" },
  ])
  await settle()
  expect(fixture.learning.snapshot.seen).toEqual(["session:old", "session:undated"])
  expect(fixture.learning.snapshot.clearedAt).toBeUndefined()
})

test("clear survives restart and excludes old and undated history while learning new messages", async () => {
  const messages: Message[] = [
    { id: "old", type: "user", text: "please run tests", time: { created: 1 } },
    { id: "undated", type: "user", text: "please run tests" },
  ]
  const fixture = await setup(async () => {}, messages)
  await settle()
  expect(fixture.learning.snapshot.seen).toEqual(["session:old", "session:undated"])
  await fixture.run("quill.clear")
  const persisted: Snapshot = JSON.parse(JSON.stringify(fixture.learning.snapshot))
  await fixture.stop()
  const restarted = await setup(async () => {}, messages, undefined, "home", undefined, persisted)
  await settle()
  expect(restarted.learning.snapshot).toEqual(persisted)
  restarted.setMessages([...messages, { id: "new", type: "user", text: "please run tests", time: { created: persisted.clearedAt! + 1 } }])
  restarted.emit("session.inbox.delivered")
  await settle()
  expect(restarted.learning.snapshot.seen).toEqual(["session:new"])
  expect(restarted.learning.snapshot.words).not.toEqual([])
  expect(restarted.learning.snapshot.clearedAt).toBe(persisted.clearedAt)
})

test.each(["sync", "storage"])("child metadata arriving during %s prevents learning", async (phase) => {
  const pending = Promise.withResolvers<void>()
  const sessions: SessionInfo[] = []
  const fixture = await setup(
    () => phase === "sync" ? pending.promise : Promise.resolve(),
    [{ id: "task", type: "user", text: "please run tests" }],
    phase === "storage" ? pending.promise : undefined,
    "session",
    sessions,
  )
  await settle()
  sessions.push({ id: "session", parentID: "parent", time: { updated: 1 } })
  pending.resolve()
  await settle()
  expect(fixture.learning.snapshot).toEqual(emptySnapshot())
  expect(fixture.toast).not.toHaveBeenCalled()
})

test("child sessions are never learned from", async () => {
  const sync = mock(async () => {})
  const sessions = [{ id: "session", parentID: "parent", time: { updated: 1 } }]
  const fixture = await setup(sync, [{ id: "task", type: "user", text: "please run tests" }], undefined, "session", sessions)
  fixture.emit("session.execution.started")
  fixture.emit("session.inbox.delivered")
  await settle()
  expect(sync).not.toHaveBeenCalled()
  expect(fixture.learning.snapshot.seen).toEqual([])
})

test("unlisted sessions without root metadata are never persisted", async () => {
  const fixture = await setup(async () => {}, [{ id: "task", type: "user", text: "please run tests" }], undefined, "session", [])
  fixture.emit("session.execution.started")
  await settle()
  expect(fixture.learning.snapshot).toEqual(emptySnapshot())
})

test("a session event after clear still queues a fresh learning pass", async () => {
  const first = Promise.withResolvers<void>()
  const second = Promise.withResolvers<void>()
  let calls = 0
  const sync = mock(() => (++calls === 1 ? first.promise : second.promise))
  const fixture = await setup(sync)
  await fixture.run("quill.clear")
  fixture.emit("session.inbox.delivered")
  first.resolve()
  await settle()
  expect(sync).toHaveBeenCalledTimes(2)
  fixture.setMessages([{ id: "new", type: "user", text: "please run tests", time: { created: Date.now() + 1000 } }])
  second.resolve()
  await settle()
  expect(fixture.learning.snapshot.seen).toEqual(["session:new"])
})

test("a storage mutation queued before clear cannot restore the old model", async () => {
  const write = Promise.withResolvers<void>()
  const fixture = await setup(async () => {}, [{ id: "old", type: "user", text: "please run tests" }], write.promise)
  await settle()
  fixture.setWriteGate(undefined)
  await fixture.run("quill.clear")
  write.resolve()
  await settle()
  expect(fixture.learning.snapshot).toEqual({ ...emptySnapshot(), clearedAt: expect.any(Number) })
})

test("a queued live event retains warning behavior after a silent backfill fails", async () => {
  const first = Promise.withResolvers<void>()
  let calls = 0
  const sync = mock(async () => {
    if (++calls === 1) await first.promise
    else throw new Error("unavailable")
  })
  const fixture = await setup(sync)
  fixture.emit("session.execution.started")
  first.reject(new Error("unavailable"))
  await settle()
  expect(sync).toHaveBeenCalledTimes(2)
  expect(fixture.toast).toHaveBeenCalledTimes(1)
})

test("shows every option warning in one toast", async () => {
  const fixture = await setup(async () => {}, [], undefined, "home", undefined, undefined, { acceptKeys: ["tab"], summonKeys: ["tab", "a,b"] })
  expect(fixture.toast).toHaveBeenCalledTimes(1)
  expect(fixture.toast).toHaveBeenCalledWith({
    title: "Quill",
    message: "tab in summonKeys ignored: already bound in acceptKeys\na,b in summonKeys ignored: keys must not contain commas",
    variant: "warning",
  })
  fixture.emit("session.execution.started")
  await settle()
  expect(fixture.toast).toHaveBeenCalledTimes(1)
})

test("turning quill off and on backfills recent sessions again", async () => {
  const fixture = await setup(mock(() => Promise.resolve()))
  await settle()
  expect(fixture.learning.snapshot.seen).toEqual([])
  await fixture.run("quill.toggle", "off")
  fixture.setMessages([{ id: "later", type: "user", text: "please run tests" }])
  await fixture.run("quill.toggle", "on")
  await settle()
  expect(fixture.learning.snapshot.seen).toEqual(["session:later"])
})

const startupSessions = ["a", "b", "c"].map((id, index) => ({ id, time: { updated: 10 - index } }))
const promptFor = (id: string) => [{ id: "m", type: "user" as const, text: `please run tests for ${id}` }]

test("startup writes prose and shell commands once to separate stores", async () => {
  const fixture = await setup(async () => {}, [
    { id: "p", type: "user", text: "please review" },
    { id: "s", type: "shell", command: "git status", time: { created: 1 } },
  ], undefined, "home", startupSessions)
  await settle()
  expect(fixture.writes).toEqual({ learning: 1, shell: 1 })
  expect(fixture.learning.snapshot.words).toEqual([["please", 3], ["review", 3]])
  expect(fixture.shell.snapshot.words).toEqual([["git", 3], ["status", 3]])
})

test("concurrent startup backfills persist once even when syncs resolve across ticks", async () => {
  const gates = new Map(startupSessions.map(({ id }) => [id, Promise.withResolvers<void>()]))
  const observe = spyOn(PersonalModel.prototype, "observe")
  try {
    const fixture = await setup((id) => gates.get(id)!.promise, [], undefined, "home", startupSessions)
    for (const { id } of startupSessions) fixture.setSessionMessages(id, promptFor(id))
    gates.get("a")!.resolve()
    await settle()
    gates.get("b")!.resolve()
    await settle()
    expect(fixture.writes.learning).toBe(0)
    expect(fixture.learning.snapshot.seen).toEqual([])
    gates.get("c")!.resolve()
    await settle()
    expect(fixture.writes.learning).toBe(1)
    expect(fixture.writes.shell).toBe(0)
    expect(fixture.learning.snapshot.seen.toSorted()).toEqual(["a:m", "b:m", "c:m"])
    expect(observe).toHaveBeenCalledTimes(3)
  } finally {
    observe.mockRestore()
  }
})

test("a failing startup sync does not cancel the others and stays silent", async () => {
  const gate = Promise.withResolvers<void>()
  const fixture = await setup(async (id) => { await gate.promise; if (id === "b") throw new Error("unavailable") }, [], undefined, "home", startupSessions)
  for (const { id } of startupSessions) fixture.setSessionMessages(id, promptFor(id))
  gate.resolve()
  await settle()
  expect(fixture.writes.learning).toBe(1)
  expect(fixture.learning.snapshot.seen.toSorted()).toEqual(["a:m", "c:m"])
  expect(fixture.toast).not.toHaveBeenCalled()
})

test("a live event commits promptly while startup backfills are still pending", async () => {
  const gate = Promise.withResolvers<void>()
  const sessions = [...startupSessions]
  const fixture = await setup((id) => id === "d" ? Promise.resolve() : gate.promise, [], undefined, "home", sessions)
  sessions.push({ id: "d", time: { updated: 0 } })
  for (const id of ["a", "b", "c", "d"]) fixture.setSessionMessages(id, promptFor(id))
  fixture.emit("session.inbox.delivered", "d")
  await settle()
  expect(fixture.writes.learning).toBe(1)
  expect(fixture.learning.snapshot.seen).toEqual(["d:m"])
  gate.resolve()
  await settle()
  expect(fixture.writes.learning).toBe(2)
  expect(fixture.learning.snapshot.seen.toSorted()).toEqual(["a:m", "b:m", "c:m", "d:m"])
})

test("a live prompt on a synced session persists before a delayed sibling resolves", async () => {
  const slow = Promise.withResolvers<void>()
  const fast = Promise.withResolvers<void>()
  const fixture = await setup((id) => id === "c" ? slow.promise : fast.promise, [], undefined, "home", startupSessions)
  for (const { id } of startupSessions) fixture.setSessionMessages(id, promptFor(id))
  fast.resolve()
  await settle()
  expect(fixture.writes.learning).toBe(0)
  fixture.setSessionMessages("a", [...promptFor("a"), { id: "n", type: "user", text: "please run tests again" }])
  fixture.emit("session.inbox.delivered", "a")
  await settle()
  expect(fixture.writes.learning).toBe(1)
  expect(fixture.learning.snapshot.seen).toEqual(["a:m", "a:n"])
  slow.resolve()
  await settle()
  expect(fixture.writes.learning).toBe(2)
  expect(fixture.learning.snapshot.seen.toSorted()).toEqual(["a:m", "a:n", "b:m", "c:m"])
})

test("private periods survive restart and exclude prose, shell and undated backfills", async () => {
  const sync = mock(async () => {})
  const fixture = await setup(sync)
  await settle()
  await fixture.run("quill.toggle", "private on")
  const time = { created: Date.now() }
  const messages: Message[] = [
    { type: "user", id: "hidden", text: "hidden prose", time },
    { type: "user", id: "unknown", text: "unknown timestamp" },
    { type: "shell", id: "cmd", command: "git status", time },
  ]
  fixture.setMessages(messages)
  fixture.emit("session.execution.started")
  await settle()
  expect(sync).toHaveBeenCalledTimes(1)
  expect(fixture.writes).toEqual({ learning: 0, shell: 0 })
  await fixture.stop()
  const restart = await setup(async () => {}, messages, undefined, "home", undefined, undefined, {}, fixture.settings)
  await settle()
  expect(restart.writes).toEqual({ learning: 0, shell: 0 })
  await restart.run("quill.toggle", "private off")
  await settle()
  const later = { created: Date.now() + 10 }
  const next = await setup(async () => {}, [
    ...messages,
    { type: "user", id: "new", text: "visible", time: later },
    { type: "shell", id: "next", command: "git diff", time: later },
  ], undefined, "home", undefined, undefined, {}, restart.settings)
  await settle()
  expect(next.learning.snapshot.seen).toEqual(["session:new"])
  expect(next.shell.snapshot.seen).toEqual(["session:next"])
})

test("private mode stops queued writes", async () => {
  const gate = Promise.withResolvers<void>()
  const fixture = await setup(async () => {}, [{ type: "user", id: "queued", text: "queued" }], gate.promise)
  await settle()
  await fixture.run("quill.toggle", "private on")
  gate.resolve()
  await settle()
  expect(fixture.learning.snapshot).toEqual(emptySnapshot())
})

test("clear shell excludes past commands from backfill without clearing prose", async () => {
  const fixture = await setup(async () => {}, [
    { type: "user", id: "p", text: "please review" },
    { type: "shell", id: "s", command: "git status", time: { created: 1 } },
  ])
  await settle()
  expect(fixture.shell.snapshot.words.length).toBe(2)
  await fixture.run("quill.toggle", "clear shell")
  fixture.emit("session.execution.started")
  await settle()
  expect(fixture.shell.snapshot).toEqual({ ...emptySnapshot(), clearedAt: expect.any(Number) })
  expect(fixture.learning.snapshot.seen).toEqual(["session:p"])
  expect(fixture.learning.snapshot.words.length).toBe(2)
})

test("manual dictionary, suppression and forgetting preserve unrelated history", async () => {
  const fixture = await setup(async () => {}, [{ type: "user", id: "p", text: "check Quill today" }])
  await settle()
  const run = (input: string) => fixture.run("quill.toggle", input)
  await run("add Quill")
  await run("add QUILL")
  expect(fixture.settings.dictionary).toEqual(["QUILL"])
  await run("ignore Quill")
  expect(fixture.settings.ignored).toEqual(["quill"])
  await run("unignore QUILL")
  expect(fixture.settings.ignored).toEqual([])
  await run("forget quill")
  fixture.emit("session.execution.started")
  await settle()
  expect(fixture.settings.dictionary).toEqual([])
  expect(fixture.learning.snapshot.words).toEqual([["check", 1], ["today", 1]])
  expect(fixture.learning.snapshot.seen).toEqual(["session:p"])
  await run("stats")
  expect(fixture.toast).toHaveBeenLastCalledWith(expect.objectContaining({ message: expect.stringMatching(/2 words.*0 shown/s) }))
})
