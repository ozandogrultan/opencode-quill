import { RGBA, TextareaRenderable } from "@opentui/core"
import { createTestRenderer } from "@opentui/core/testing"
import { createStore, produce } from "solid-js/store"
import frequencies from "subtlex-word-frequencies"
import { ComposerGhost, type Composer } from "../src/ghost"
import { emptySnapshot, PersonalModel, WordPredictor, type Snapshot } from "../src/predictor"
import { phraseTail } from "../src/phrase"
import { completionQuery } from "../src/prose"
import plugin from "../src/tui"

async function measure(name: string, run: () => unknown, iterations = 1, samples = 25) {
  const times: number[] = []
  for (let i = -4; i < samples; i++) {
    const start = performance.now()
    for (let j = 0; j < iterations; j++) await run()
    if (i >= 0) times.push((performance.now() - start) / iterations)
  }
  times.sort((a, b) => a - b)
  const percentile = (p: number) => times[Math.ceil(samples * p) - 1].toFixed(4).padStart(10)
  console.log(name.padEnd(30), percentile(0.5), percentile(0.95))
}

const text = "Please review the changes in `src/tui.tsx` and run the tests. Check GitHub for updates."
const prompts = Array.from({ length: 200 }, (_, i) => ({ id: String(i), text }))
const model = new PersonalModel()
const words = frequencies.slice(0, 4000).map(({ word }) => word)
model.observe(words.map((word, i) => ({ id: `seed:${i}`, text: `${word} check ${word} again` })))
const snapshot = model.snapshot()
const sessions = Array.from({ length: 8 }, (_, i) => ({ id: `session:${i}`, time: { updated: i } }))
const messages = prompts.slice(0, 25).map((prompt) => ({ ...prompt, type: "user" }))

async function startup() {
  let writes = 0
  const store = (snapshot: Snapshot) => {
    const [state, set] = createStore({ snapshot })
    return [state, async (change: (draft: { snapshot: Snapshot }) => void) => {
      set(produce(change))
      writes++
    }]
  }
  const learning = store(structuredClone(snapshot))
  const context = {
    options: {},
    storage: { store: (key: string) => key === "settings" ? [{ enabled: true }] : key === "learning" ? learning : store(emptySnapshot()) },
    data: {
      session: { list: () => sessions, message: { sync: async () => {}, list: () => messages } },
      on: () => () => {},
    },
    ui: { router: { current: () => ({ type: "home" }) }, slot: () => () => {} },
    keymap: { mode: { current: () => "base" }, layer: () => {} },
    renderer: { setFrameCallback: () => {}, removeFrameCallback: () => {} },
  } as unknown as Parameters<typeof plugin.setup>[0]
  const dispose = await plugin.setup(context)
  try {
    await new Promise<void>((resolve) => setImmediate(resolve))
    const result = learning[0] as { snapshot: Snapshot }
    if (result.snapshot.seen.length !== snapshot.seen.length + 200) throw new Error("Incomplete startup backfill")
    return writes
  } finally {
    await dispose?.()
  }
}

console.log(`Synthetic model: ${snapshot.words.length} words, ${snapshot.seen.length} messages; startup: ${await startup()} writes`)
console.log("Milliseconds per operation".padEnd(30), "       p50", "       p95")
await measure("Startup: 8 x 25 prompts", startup, 1, 15)
await measure("Learn 200 prompts", () => new PersonalModel().observe(prompts))
await measure("Restore + learn + snapshot", () => {
  const restored = new PersonalModel(snapshot)
  restored.observe(prompts.slice(0, 1))
  return restored.snapshot()
})
await measure("Serialize snapshot", () => JSON.stringify(snapshot))
const predictor = new WordPredictor(frequencies)
model.observe(prompts.slice(0, 1))
const changed = model.snapshot()
let alternate = false
await measure("Rebuild personal indexes", () => {
  alternate = !alternate
  predictor.setPersonal(alternate ? changed : snapshot)
})
predictor.setPersonal(snapshot)
const ledger = { ...snapshot, seen: [...snapshot.seen, "ignored"] }
await measure("Ledger-only refresh", () => predictor.setPersonal(ledger))
for (const prefix of ["please che", "please chekc"]) {
  const query = completionQuery(prefix, prefix.length)!
  await measure(`Predict: ${prefix}`, () => predictor.candidates(query), 20)
}

const phraseModel = new PersonalModel()
phraseModel.observe(Array.from({ length: 12 }, (_, index) => ({ id: `phrase:${index}`, text: "please run the tests today" })))
const phrasePredictor = new WordPredictor([])
phrasePredictor.setPersonal(phraseModel.snapshot())
const phraseDraft = "please ru"
const phrasePrediction = phrasePredictor.candidates(completionQuery(phraseDraft, phraseDraft.length)!)[0]
if (!phrasePrediction || !phraseTail(phrasePredictor, phraseDraft, phrasePrediction)) throw new Error("Expected a phrase tail")
await measure("Phrase tail: please ru", () => phraseTail(phrasePredictor, phraseDraft, phrasePrediction), 20)

const draft = "review changes ".repeat(600) + "please comp"
const ranges = Array.from({ length: 32 }, (_, i) => [i * 200, i * 200 + 6] as const)
await measure("Query: 9k chars, 32 marks", () => completionQuery(draft, draft.length, ranges), 5)
const { renderer, renderOnce } = await createTestRenderer({ width: 100, height: 8 })
try {
  const editor = new TextareaRenderable(renderer, { id: "bench", width: 100, height: 4, wrapMode: "word" })
  renderer.root.add(editor)
  editor.setText(draft)
  for (const [start, end] of ranges) editor.extmarks.create({ start, end })
  editor.gotoBufferEnd()
  editor.focus()
  const view: Composer = { editor, normal: true, focused: editor, mode: "base", selected: false, enabled: true }
  const ghost = new ComposerGhost(editor, new WordPredictor([{ word: "complete", count: 10 }]), () => view, () => RGBA.fromHex("#888888"), renderer)
  try {
    await renderOnce()
    if (!ghost.visible()) throw new Error("Expected a visible completion")
    await measure("Redraw: 9k chars, 32 marks", renderOnce, 20)
  } finally {
    ghost.dispose()
  }
} finally {
  renderer.destroy()
}
