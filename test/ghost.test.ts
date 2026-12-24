import { afterEach, expect, spyOn, test } from "bun:test"
import { BoxRenderable, InputRenderable, RGBA, TextareaRenderable } from "@opentui/core"
import { createTestRenderer } from "@opentui/core/testing"
import { ComposerGhost, dimGhostColor, eligibleComposer, findComposer, opaqueBackground, type Composer } from "../src/ghost"
import { PromptMemory } from "../src/prompts"
import { usageFor, type Usage, type UsageCounts, type UsageKind } from "../src/usage"
import { completionLayer } from "../src/keymap"
import { resolveOptions } from "../src/options"
import { PersonalModel, WordPredictor } from "../src/predictor"
import { proseGrammar } from "../src/prose"
import { phraseTail } from "../src/phrase"

const cleanups: (() => void)[] = []
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup() })

const pickerColors = {
  text: RGBA.fromHex("#ffffff"),
  muted: RGBA.fromHex("#aaaaaa"),
  background: RGBA.fromValues(0.13, 0.13, 0.13, 0.3),
}

async function setup(text = "please comp", width = 60, completeAtLineEnd = false, cycle = () => false, top = 1, summon?: string, usage?: (kind: UsageKind) => Usage | undefined) {
  const testing = await createTestRenderer({ width, height: Math.max(8, top + 2) })
  cleanups.push(() => testing.renderer.destroy())
  const parent = new BoxRenderable(testing.renderer, { id: "composer", width, height: top + 3, paddingLeft: 2, paddingTop: top })
  const editor = new TextareaRenderable(testing.renderer, { id: "input", width: "100%", height: 2, wrapMode: "word" })
  parent.add(editor)
  testing.renderer.root.add(parent)
  editor.setText(text)
  editor.gotoBufferEnd()
  editor.focus()
  const view: Composer = { editor, normal: true, focused: editor, mode: "base", selected: false, enabled: true }
  const predictor = new WordPredictor([{ word: "complete", count: 10 }, { word: "réviser", count: 10 }])
  const ghost = new ComposerGhost(editor, predictor, () => view, () => RGBA.fromHex("#888888"), testing.renderer, completeAtLineEnd, undefined,
    () => ({ cycle: cycle(), summon, accept: "Tab", dismiss: "Esc", colors: pickerColors }), usage)
  cleanups.push(() => ghost.dispose())
  await testing.renderOnce()
  return { ...testing, editor, ghost, view, predictor }
}

test("paints ghost text at the real cursor without changing the draft", async () => {
  const fixture = await setup()
  expect(fixture.captureCharFrame()).toContain("please complete")
  expect(fixture.editor.plainText).toBe("please comp")
  expect(fixture.ghost.visible()).toBe(true)
  expect(fixture.ghost.accept()).toBe(true)
  expect(fixture.editor.plainText).toBe("please complete")
})

test("discovers only an unambiguous live composer with clipboard capability", async () => {
  const fixture = await setup()
  const parent = fixture.editor.parent!
  const footer = new BoxRenderable(fixture.renderer, { id: "footer" })
  const marker = new BoxRenderable(fixture.renderer, { id: "marker" })
  footer.add(marker)
  parent.add(footer)
  const isEditor = (node: import("@opentui/core").Renderable): node is TextareaRenderable => node instanceof TextareaRenderable && !(node instanceof InputRenderable)
  expect(findComposer(marker, isEditor)).toBeUndefined()
  Object.defineProperty(fixture.editor, "getClipboardText", { value: () => "", configurable: true })
  expect(findComposer(marker, isEditor)).toBe(fixture.editor)
  const search = new InputRenderable(fixture.renderer, { id: "search" })
  parent.add(search)
  expect(findComposer(marker, isEditor)).toBe(fixture.editor)
  const other = new TextareaRenderable(fixture.renderer, { id: "other" })
  parent.add(other)
  expect(findComposer(marker, isEditor)).toBeUndefined()
  other.destroy()
  expect(findComposer(marker, isEditor)).toBe(fixture.editor)
  Object.defineProperty(fixture.editor, "getClipboardText", { value: undefined, configurable: true })
  expect(findComposer(marker, isEditor)).toBeUndefined()
  Object.defineProperty(fixture.editor, "getClipboardText", { value: () => "", configurable: true })
  expect(findComposer(marker, isEditor)).toBe(fixture.editor)
  fixture.editor.destroy()
  expect(findComposer(marker, isEditor)).toBeUndefined()
  marker.destroy()
  expect(findComposer(marker, isEditor)).toBeUndefined()
  expect(findComposer(undefined, isEditor)).toBeUndefined()
})

test.each(["please comp", "😊 漢字 comp", "please re\u0301"])("opt-in logical-line-end insertion preserves trailing lines, callbacks and single-step undo: %s", async (line) => {
  const text = `${line}\nkeep this line\n[Image 1]`
  const fixture = await setup(text, 60, true)
  fixture.editor.cursorOffset = fixture.editor.editBuffer.measureText(line)
  const start = fixture.editor.editBuffer.measureText(`${line}\nkeep this line\n`)
  const metadata = { attachment: "synthetic-image" }
  const mark = fixture.editor.extmarks.create({ start, end: start + 9, virtual: true, metadata })
  const original = fixture.editor.extmarks.getAll().map((mark) => ({ ...mark }))
  let changed = 0
  let submitted = 0
  const onContentChange = () => { changed++ }
  const onSubmit = () => { submitted++ }
  fixture.editor.onContentChange = onContentChange
  fixture.editor.onSubmit = onSubmit
  await fixture.renderOnce()
  expect(fixture.ghost.visible()).toBe(true)
  expect(fixture.editor.plainText).toBe(text)
  expect(fixture.ghost.accept()).toBe(true)
  const suffix = line.endsWith("comp") ? "lete" : "viser"
  expect(fixture.editor.plainText).toBe(`${line}${suffix}\nkeep this line\n[Image 1]`)
  expect(fixture.editor.editBuffer.getTextRange(0, fixture.editor.cursorOffset)).toBe(line + suffix)
  await fixture.renderOnce()
  expect(changed).toBeGreaterThan(0)
  expect(submitted).toBe(0)
  expect(fixture.editor.onContentChange).toBe(onContentChange)
  expect(fixture.editor.onSubmit).toBe(onSubmit)
  expect(fixture.editor.extmarks.getMetadataFor(mark)).toEqual(metadata)
  expect(fixture.editor.extmarks.getAll()).toEqual(original.map((mark) => ({ ...mark, start: mark.start + suffix.length, end: mark.end + suffix.length })))
  expect(fixture.editor.undo()).toBe(true)
  expect(fixture.editor.plainText).toBe(text)
  expect(fixture.editor.extmarks.getAll()).toEqual(original)
  expect(fixture.editor.redo()).toBe(true)
  expect(fixture.editor.plainText).toBe(`${line}${suffix}\nkeep this line\n[Image 1]`)
  expect(fixture.editor.extmarks.getMetadataFor(mark)).toEqual(metadata)
})

test("line-end completion is disabled by default and never appears at a visual wrap or inside code", async () => {
  const fixture = await setup("please comp\nlater")
  fixture.editor.cursorOffset = 11
  await fixture.renderOnce()
  expect(fixture.ghost.visible()).toBe(false)
  const enabled = await setup("please comp later words", 17, true)
  enabled.editor.cursorOffset = 11
  await enabled.renderOnce()
  expect(enabled.ghost.visible()).toBe(false)
  for (const text of ["```\nplease comp\n```", "please `comp\nlater`", "please comp\n\nlater"]) {
    enabled.editor.setText(text)
    enabled.editor.cursorOffset = text.startsWith("please comp\n\n") ? 12 : enabled.editor.editBuffer.measureText(text.slice(0, text.indexOf("comp") + 4))
    await enabled.renderOnce()
    expect(enabled.ghost.visible()).toBe(false)
    expect(enabled.ghost.accept()).toBe(false)
  }
})

test("line-end suggestions never replace words, including casing corrections", async () => {
  const fixture = await setup("please cmplete\nlater", 60, true)
  fixture.editor.cursorOffset = 14
  await fixture.renderOnce()
  expect(fixture.ghost.visible()).toBe(false)
  expect(fixture.ghost.accept()).toBe(false)
  const model = new PersonalModel()
  model.observe([{ id: "a", text: "ask Ozan today" }, { id: "b", text: "ask Ozan today" }])
  fixture.predictor.setPersonal(model.snapshot())
  fixture.editor.setText("ask oz\nlater")
  fixture.editor.cursorOffset = 6
  await fixture.renderOnce()
  expect(fixture.ghost.visible()).toBe(false)
  fixture.editor.setText("ask Oz\nlater")
  fixture.editor.cursorOffset = 6
  await fixture.renderOnce()
  expect(fixture.ghost.accept()).toBe(true)
  expect(fixture.editor.plainText).toBe("ask Ozan\nlater")
})

test("line-local cycling resets on cursor changes and incremental typing preserves the trailing draft", async () => {
  const fixture = await setup("please comp\nplease comp", 60, true)
  const model = new PersonalModel()
  model.observe(Array.from({ length: 10 }, (_, index) => ({ id: String(index), text: index < 6 ? "please complete" : "please compare" })))
  fixture.predictor.setPersonal(model.snapshot())
  fixture.editor.cursorOffset = 11
  await fixture.renderOnce()
  expect(fixture.ghost.cycle(1)).toBe(true)
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).toContain("please compare")
  fixture.editor.gotoBufferEnd()
  expect(fixture.ghost.accept()).toBe(false)
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).toContain("please complete")
  fixture.editor.cursorOffset = 11
  await fixture.renderOnce()
  fixture.editor.insertText("l")
  expect(fixture.ghost.accept()).toBe(false)
  await fixture.renderOnce()
  expect(fixture.ghost.accept()).toBe(true)
  expect(fixture.editor.plainText).toBe("please complete\nplease comp")
})

test("line-end next-word acceptance leaves subsequent lines untouched", async () => {
  const fixture = await setup("please run \nlater", 60, true)
  const model = new PersonalModel()
  model.observe([{ id: "a", text: "please run tests" }, { id: "b", text: "please run tests" }])
  fixture.predictor.setPersonal(model.snapshot())
  fixture.editor.cursorOffset = 11
  await fixture.renderOnce()
  expect(fixture.ghost.accept()).toBe(true)
  expect(fixture.editor.plainText).toBe("please run tests\nlater")
  expect(fixture.editor.undo()).toBe(true)
  expect(fixture.editor.plainText).toBe("please run \nlater")
})

test("line-end dismissal does not suppress suggestions at a different logical line end", async () => {
  const fixture = await setup("please comp\nplease comp", 60, true)
  fixture.editor.cursorOffset = 11
  await fixture.renderOnce()
  expect(fixture.ghost.dismiss()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.ghost.visible()).toBe(false)
  fixture.editor.gotoBufferEnd()
  await fixture.renderOnce()
  expect(fixture.ghost.visible()).toBe(true)
})

test.each([[13, "please comp"], [14, "please comp…"], [16, "please comple…"]] as const)("line-end ghost never overwrites the next logical line when width is %s", async (width, line) => {
  const fixture = await setup("please comp\nright", width, true)
  fixture.editor.cursorOffset = 11
  await fixture.renderOnce()
  expect(fixture.captureCharFrame().split("\n").slice(1, 3).map((row) => row.trim())).toEqual([line, "right"])
  expect(fixture.ghost.accept()).toBe(width > 13)
  expect(fixture.editor.plainText).toBe(width > 13 ? "please complete\nright" : "please comp\nright")
})

test("cycles confident alternatives without editing, wraps, and accepts with native undo", async () => {
  let cycle = false
  const fixture = await setup("please comp", 60, false, () => cycle)
  const model = new PersonalModel()
  model.observe(Array.from({ length: 10 }, (_, index) => ({ id: String(index), text: index < 6 ? "please complete" : "please compare" })))
  fixture.predictor.setPersonal(model.snapshot())
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).toContain("please complete")
  expect(fixture.captureCharFrame()).not.toContain("1/2")
  cycle = true
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).toContain("please complete  1/2")
  expect(fixture.ghost.cycle(1)).toBe(true)
  expect(fixture.editor.plainText).toBe("please comp")
  expect(fixture.ghost.accept()).toBe(true)
  expect(fixture.editor.plainText).toBe("please comp")
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).toContain("please compare  2/2")
  expect(fixture.ghost.cycle(1)).toBe(true)
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).toContain("please complete")
  expect(fixture.ghost.cycle(-1)).toBe(true)
  await fixture.renderOnce()
  expect(fixture.ghost.accept()).toBe(true)
  expect(fixture.editor.plainText).toBe("please compare")
  expect(fixture.editor.undo()).toBe(true)
  expect(fixture.editor.plainText).toBe("please comp")
  expect(fixture.editor.redo()).toBe(true)
  expect(fixture.editor.plainText).toBe("please compare")
})

test.each(["draft end", "line end", "attachment"])("preserves a legal append when contraction replacement is unavailable: %s", async (mode) => {
  const line = "please cant"
  const text = mode === "line end" ? `${line}\nlater` : mode === "attachment" ? `[Image 1]\n${line}` : line
  const fixture = await setup(text, 60, true)
  if (mode === "line end") fixture.editor.cursorOffset = line.length
  if (mode === "attachment") fixture.editor.extmarks.create({ start: 0, end: 9, virtual: true })
  const model = new PersonalModel()
  model.observe(["please can't", "please can't", "try cantaloupe", "try cantaloupe"].map((text, id) => ({ text, id: String(id) })))
  fixture.predictor.setPersonal(model.snapshot())
  await fixture.renderOnce()
  if (mode === "draft end") {
    expect(fixture.captureCharFrame()).toContain("please cant → can't")
    expect(fixture.ghost.accept()).toBe(true)
    expect(fixture.editor.plainText).toBe("please can't")
    return
  }
  expect(fixture.captureCharFrame()).toContain("please cantaloupe")
  expect(fixture.ghost.dismiss()).toBe(true)
  expect(fixture.ghost.summon()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).toContain("please cantaloupe")
  expect(fixture.ghost.accept()).toBe(true)
  expect(fixture.editor.plainText).toBe(text.replace(line, "please cantaloupe"))
})

test("summon shows low-confidence alternatives for the current draft only", async () => {
  const fixture = await setup("please lo", 60, false, () => false, 7, "Ctrl+Y")
  const model = new PersonalModel()
  model.observe(["local", "locally", "location", "locus", "lock", "locker"].flatMap((word) =>
    [1, 2].map((number) => ({ id: `${word}:${number}`, text: word }))))
  fixture.predictor.setPersonal(model.snapshot())
  await fixture.renderOnce()
  expect(fixture.ghost.visible()).toBe(false)
  fixture.view.selected = true
  expect(fixture.ghost.summon()).toBe(false)
  fixture.view.selected = false
  expect(fixture.ghost.summon()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).toMatch(/› lo\w+/)
  expect(fixture.captureCharFrame()).toMatch(/please lo\w+/)
  expect(fixture.ghost.pickerVisible()).toBe(true)
  fixture.editor.insertText("x")
  expect(fixture.ghost.pickerVisible()).toBe(false)
  await fixture.renderOnce()
  expect(fixture.ghost.visible()).toBe(false)
  expect(fixture.editor.plainText).toBe("please lox")
})

test("a single explicitly summoned next word stays inline", async () => {
  const fixture = await setup("please ", 60, false, () => false, 4, "Ctrl+Y")
  spyOn(fixture.predictor, "candidates").mockImplementation((_query, _limit, summoned) =>
    summoned ? [{ word: "try", suffix: "Try", confidence: 0.1 }] : [])
  fixture.ghost.invalidate()
  await fixture.renderOnce()
  expect(fixture.ghost.visible()).toBe(false)
  expect(fixture.ghost.summon()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).toContain("please Try")
  expect(fixture.captureCharFrame()).not.toContain("choices")
  expect(fixture.ghost.pickerVisible()).toBe(false)
  expect(fixture.ghost.summon()).toBe(false)
})

test("shows a quiet count and draws an opaque, outlined picker above the typed prefix", async () => {
  const fixture = await setup("漢字 CoMp", 60, false, () => false, 5, "Ctrl+Y")
  const candidates = spyOn(fixture.predictor, "candidates").mockReturnValue([
    { word: "complete", suffix: "lete", confidence: 0.6 },
    { word: "compare", suffix: "Compare", confidence: 0.4, replace: 4 },
  ])
  fixture.ghost.invalidate()
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).toContain("漢字 CoMplete  1/2")
  expect(fixture.captureCharFrame()).not.toContain("Ctrl+Y")
  expect(fixture.ghost.pickerVisible()).toBe(false)
  expect(fixture.ghost.summon()).toBe(true)
  expect(fixture.ghost.pickerVisible()).toBe(false)
  await fixture.renderOnce()
  const rows = fixture.captureCharFrame().split("\n")
  expect(rows[0]).toMatch(/┌─+┐/)
  expect(rows[1]).toMatch(/│ › CoMplete +│/)
  expect(rows[2]).toMatch(/│   Compare +│/)
  expect(rows[3]).toContain("↑/↓ move · Tab accept · Esc close")
  expect(rows[4]).toMatch(/└─+┘/)
  expect(rows[5]).toContain("漢字 CoMplete")
  const highlighted = fixture.captureSpans().lines[1].spans.find((span) => span.text.includes("CoMplete"))
  const unselected = fixture.captureSpans().lines[2].spans.find((span) => span.text.includes("Compare"))
  const { r, g, b } = pickerColors.background
  const opaqueBackground = RGBA.fromValues(r, g, b, 1)
  expect(highlighted?.fg).toEqual(opaqueBackground)
  expect(highlighted?.bg).toEqual(pickerColors.text)
  expect(unselected?.bg).toEqual(opaqueBackground)
  expect(fixture.ghost.pickerVisible()).toBe(true)
  expect(fixture.ghost.cycle(1)).toBe(true)
  expect(fixture.ghost.cycle(1)).toBe(true)
  expect(fixture.ghost.cycle(-1)).toBe(true)
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).toContain("› Compare")
  expect(fixture.captureCharFrame()).toContain("漢字 CoMp → Compare")
  expect(fixture.ghost.cycle(-1)).toBe(true)
  expect(fixture.ghost.accept()).toBe(true)
  expect(fixture.editor.plainText).toBe("漢字 CoMplete")
  expect(candidates).toHaveBeenCalledTimes(1)
})

test("picker Escape closes the list without editing or discarding the inline suggestion", async () => {
  const fixture = await setup("please comp", 60, false, () => true, 4, "Ctrl+Y")
  const model = new PersonalModel()
  model.observe(["please complete", "please compare"].flatMap((text) =>
    [1, 2].map((index) => ({ id: `${text}:${index}`, text }))))
  fixture.predictor.setPersonal(model.snapshot())
  await fixture.renderOnce()
  expect(fixture.ghost.cycle(1)).toBe(true)
  await fixture.renderOnce()
  expect(fixture.ghost.pickerVisible()).toBe(true)
  expect(fixture.ghost.dismiss()).toBe(true)
  expect(fixture.ghost.pickerVisible()).toBe(false)
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).not.toContain("›")
  expect(fixture.captureCharFrame()).toContain("2/2")
  expect(fixture.captureCharFrame()).not.toContain("Ctrl+Y")
  expect(fixture.ghost.visible()).toBe(true)
  expect(fixture.editor.plainText).toBe("please comp")
  expect(fixture.ghost.summon()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.ghost.pickerVisible()).toBe(true)
  fixture.view.selected = true
  expect(fixture.ghost.pickerVisible()).toBe(false)
  await fixture.renderOnce()
  fixture.view.selected = false
  await fixture.renderOnce()
  expect(fixture.ghost.visible()).toBe(true)
  expect(fixture.ghost.pickerVisible()).toBe(false)
})

test("moving back to a painted picker cannot revive it after summon replaced the memo without rendering", async () => {
  const fixture = await setup("please comp", 60, false, () => false, 4, "Ctrl+Y")
  const model = new PersonalModel()
  model.observe(["please complete", "please compare"].flatMap((text) =>
    [1, 2].map((index) => ({ id: `${text}:${index}`, text }))))
  fixture.predictor.setPersonal(model.snapshot())
  await fixture.renderOnce()
  expect(fixture.ghost.summon()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.ghost.pickerVisible()).toBe(true)
  fixture.editor.moveCursorLeft()
  expect(fixture.ghost.summon()).toBe(false)
  fixture.editor.moveCursorRight()
  expect(fixture.ghost.accept()).toBe(false)
  expect(fixture.ghost.visible()).toBe(false)
  expect(fixture.ghost.pickerVisible()).toBe(false)
  expect(fixture.ghost.cycle(1)).toBe(false)
  expect(fixture.ghost.dismiss()).toBe(false)
  expect(fixture.editor.plainText).toBe("please comp")
})

test("summon alone cycles inline after the first attempt cannot draw a picker", async () => {
  const fixture = await setup("please comp", 60, false, () => false, 1, "Ctrl+Y")
  const model = new PersonalModel()
  model.observe(Array.from({ length: 10 }, (_, index) => ({ id: String(index), text: index < 6 ? "please complete" : "please compare" })))
  fixture.predictor.setPersonal(model.snapshot())
  const down = completionLayer(resolveOptions({}), () => fixture.ghost).commands!.find((command) => command.bind === "down")!
  await fixture.renderOnce()
  expect(fixture.ghost.summon()).toBe(true)
  expect(fixture.ghost.summon()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).toContain("please complete  1/2")
  expect(fixture.ghost.pickerVisible()).toBe(false)
  expect((down.enabled as () => boolean)()).toBe(false)
  expect(down.run()).toBe(false)
  expect(fixture.ghost.summon()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).toContain("please compare  2/2")
  expect(fixture.ghost.pickerVisible()).toBe(false)
  expect(fixture.ghost.summon()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).toContain("please complete")
  expect(fixture.editor.plainText).toBe("please comp")
})

test("picker anchors above the editor top when the cursor is on a later row and keeps earlier draft rows", async () => {
  const fixture = await setup("prior draft line\nplease comp", 22, false, () => true, 4, "Ctrl+Y")
  const model = new PersonalModel()
  model.observe(["please complete", "please compare"].flatMap((text) =>
    [1, 2].map((index) => ({ id: `${text}:${index}`, text }))))
  fixture.predictor.setPersonal(model.snapshot())
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).toMatch(/please (complete|compare)  1\/2/)
  expect(fixture.ghost.summon()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.ghost.pickerVisible()).toBe(true)
  const rows = fixture.captureCharFrame().split("\n")
  expect(rows.findIndex((row) => row.includes("›"))).toBeLessThan(fixture.editor.screenY)
  expect(rows.join("\n")).toContain("prior draft line")
  expect(fixture.ghost.cycle(1)).toBe(true)
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).toMatch(/› (complete|compare)/)
})

test("resize invalidates a drawn picker before repaint and restores only the fitting inline ghost", async () => {
  const fixture = await setup("comp", 60, false, () => false, 4, "Ctrl+Y")
  spyOn(fixture.predictor, "candidates").mockReturnValue([
    { word: "complete", suffix: "lete", confidence: 0.6 },
    { word: "compare", suffix: "are", confidence: 0.4 },
  ])
  fixture.ghost.invalidate()
  await fixture.renderOnce()
  expect(fixture.ghost.summon()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.ghost.pickerVisible()).toBe(true)
  fixture.resize(11, 8)
  expect(fixture.ghost.pickerVisible()).toBe(false)
  await fixture.renderOnce()
  expect(fixture.ghost.pickerVisible()).toBe(false)
  expect(fixture.captureCharFrame()).not.toContain("›")
  expect(fixture.captureCharFrame()).toContain("complete")
  expect(fixture.ghost.accept()).toBe(true)
})

test("cycling falls through for a single candidate and invalidates on model or extmark changes", async () => {
  const fixture = await setup()
  expect(fixture.ghost.cycle(1)).toBe(false)
  const model = new PersonalModel()
  model.observe([{ id: "new", text: "please complete" }])
  fixture.predictor.setPersonal(model.snapshot())
  expect(fixture.ghost.visible()).toBe(false)
  expect(fixture.ghost.accept()).toBe(false)
  await fixture.renderOnce()
  fixture.editor.extmarks.create({ start: 0, end: 2 })
  expect(fixture.ghost.visible()).toBe(false)
  expect(fixture.ghost.cycle(1)).toBe(false)
})

test.each(["text", "cursor", "extmark", "model"])("cycling resets to the best candidate after %s changes", async (change) => {
  const fixture = await setup()
  const model = new PersonalModel()
  model.observe(Array.from({ length: 10 }, (_, index) => ({ id: String(index), text: index < 6 ? "please complete" : "please compare" })))
  fixture.predictor.setPersonal(model.snapshot())
  await fixture.renderOnce()
  expect(fixture.ghost.cycle(1)).toBe(true)
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).toContain("please compare")
  if (change === "text") fixture.editor.insertText("l")
  if (change === "cursor") fixture.editor.moveCursorLeft()
  if (change === "extmark") fixture.editor.extmarks.create({ start: 0, end: 2 })
  if (change === "model") {
    model.observe([{ id: "new", text: "please complete" }])
    fixture.predictor.setPersonal(model.snapshot())
  }
  expect(fixture.ghost.cycle(1)).toBe(false)
  expect(fixture.ghost.accept()).toBe(false)
  await fixture.renderOnce()
  if (change === "cursor") {
    fixture.editor.gotoBufferEnd()
    await fixture.renderOnce()
  }
  expect(fixture.captureCharFrame()).toContain("please complete")
})

test("unchanged redraws reuse ranked candidates and a changed model refreshes them", async () => {
  const fixture = await setup()
  const candidates = spyOn(fixture.predictor, "candidates")
  fixture.ghost.invalidate()
  for (let frame = 0; frame < 20; frame++) await fixture.renderOnce()
  expect(candidates).toHaveBeenCalledTimes(1)
  const model = new PersonalModel()
  model.observe([{ id: "ignored", text: "x".repeat(4001) }])
  fixture.predictor.setPersonal(model.snapshot())
  await fixture.renderOnce()
  expect(candidates).toHaveBeenCalledTimes(1)
  model.observe([{ id: "new", text: "please complete" }])
  fixture.predictor.setPersonal(model.snapshot())
  await fixture.renderOnce()
  expect(candidates).toHaveBeenCalledTimes(2)
})

test("cycling to an alternative wider than the row shows it clipped", async () => {
  const fixture = await setup("please comp", 17)
  const model = new PersonalModel()
  model.observe(Array.from({ length: 10 }, (_, index) => ({ id: String(index), text: index < 6 ? "please complete" : "please complicated" })))
  fixture.predictor.setPersonal(model.snapshot())
  await fixture.renderOnce()
  expect(fixture.ghost.cycle(1)).toBe(true)
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).toContain("please complic…")
  expect(fixture.ghost.accept()).toBe(true)
  expect(fixture.editor.plainText).toBe("please complicated")
})

test.each([[3, "le…"], [2, "l…"], [1, "…"]] as const)("a completion wider than the %i columns left is clipped and accepted whole", async (room, clipped) => {
  const fixture = await setup("please comp", 13 + room)
  expect(fixture.captureCharFrame()).toContain(`please comp${clipped}`)
  expect(fixture.editor.plainText).toBe("please comp")
  expect(fixture.ghost.accept()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.editor.plainText).toBe("please complete")
  expect(fixture.captureCharFrame().split("\n")[2].trim()).toBe("complete")
})

test("next words and corrections wider than the row stay hidden", async () => {
  const fixture = await setup("please ", 12)
  const candidates = spyOn(fixture.predictor, "candidates").mockReturnValue([{ word: "complete", suffix: "complete", confidence: 1 }])
  fixture.ghost.invalidate()
  await fixture.renderOnce()
  expect(fixture.ghost.visible()).toBe(false)
  fixture.editor.setText("cmplete")
  fixture.editor.gotoBufferEnd()
  candidates.mockReturnValue([{ word: "complete", suffix: "complete", confidence: 1, replace: 7 }])
  await fixture.renderOnce()
  expect(fixture.ghost.visible()).toBe(false)
  expect(fixture.ghost.summon()).toBe(false)
})

test("summon opens the picker when no columns are left, even for one completion", async () => {
  const fixture = await setup("please comp", 13, false, () => false, 4, "Ctrl+Y")
  fixture.resize(20, 8)
  fixture.editor.parent!.width = 20
  fixture.editor.setText("please please comp")
  fixture.editor.gotoBufferEnd()
  await fixture.renderOnce()
  expect(fixture.editor.visualCursor.visualCol).toBe(fixture.editor.width)
  expect(fixture.ghost.visible()).toBe(false)
  expect(fixture.ghost.summon()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.ghost.pickerVisible()).toBe(true)
  expect(fixture.captureCharFrame()).toContain("› complete")
  expect(fixture.ghost.dismiss()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.ghost.visible()).toBe(false)
  expect(fixture.captureCharFrame()).not.toContain("›")
  expect(fixture.ghost.summon()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.ghost.accept()).toBe(true)
  expect(fixture.editor.plainText).toBe("please please complete")
})

test("closing a picker opened with no columns left restores automatic suggestions", async () => {
  const fixture = await setup("please please comp", 20, false, () => false, 3, "Ctrl+Y")
  const automatic = [
    { word: "complete", suffix: "lete", confidence: 0.4 },
    { word: "compare", suffix: "are", confidence: 0.3 },
    { word: "company", suffix: "any", confidence: 0.3 },
  ]
  const candidates = spyOn(fixture.predictor, "candidates").mockReturnValue(automatic)
  const reopen = async (width: number) => {
    fixture.resize(width, 8)
    fixture.editor.parent!.width = width
    await fixture.renderOnce()
  }
  fixture.ghost.invalidate()
  await fixture.renderOnce()
  expect(fixture.ghost.summon()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).toContain("› complete")
  expect(fixture.captureCharFrame()).not.toContain("compare")
  expect(fixture.ghost.dismiss()).toBe(true)
  await reopen(60)
  expect(fixture.captureCharFrame()).toContain("please please complete  1/3")
  expect(fixture.ghost.canCycle()).toBe(true)
  await reopen(20)
  candidates.mockImplementation((_query, _limit, summoned) => summoned ? automatic : [])
  fixture.ghost.invalidate()
  await fixture.renderOnce()
  expect(fixture.ghost.summon()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.ghost.pickerVisible()).toBe(true)
  expect(fixture.ghost.dismiss()).toBe(true)
  await reopen(60)
  expect(fixture.ghost.visible()).toBe(false)
  expect(fixture.captureCharFrame()).not.toContain("complete")
})

test.each([true, false])("summon finds other words when the only automatic one is clipped (painted: %s)", async (painted) => {
  const fixture = await setup("please please comp", 23, false, () => false, 6, "Ctrl+Y")
  const predictor = new WordPredictor([{ word: "complicated", count: 100 }, { word: "company", count: 10 }, { word: "compare", count: 10 }])
  const ranked = predictor.candidates.bind(predictor)
  spyOn(fixture.predictor, "candidates").mockImplementation(ranked)
  fixture.ghost.invalidate()
  if (painted) {
    await fixture.renderOnce()
    expect(fixture.captureCharFrame()).toContain("compli…")
  }
  expect(fixture.ghost.canCycle()).toBe(false)
  expect(fixture.ghost.summon()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.ghost.pickerVisible()).toBe(true)
  expect(fixture.captureCharFrame()).toContain("› complicated")
  expect(fixture.captureCharFrame()).toContain("company")
  expect(fixture.captureCharFrame()).toContain("compare")
  expect(fixture.ghost.cycle(1)).toBe(true)
  await fixture.renderOnce()
  expect(fixture.ghost.accept()).toBe(true)
  expect(fixture.editor.plainText).toMatch(/^please please comp(any|are)$/)
})

test("summon falls through when a clipped word has no alternatives", async () => {
  const fixture = await setup("please comp", 16, false, () => false, 6, "Ctrl+Y")
  expect(fixture.captureCharFrame()).toContain("please comple…")
  expect(fixture.ghost.summon()).toBe(false)
  expect(fixture.ghost.visible()).toBe(true)
  expect(fixture.ghost.accept()).toBe(true)
  expect(fixture.editor.plainText).toBe("please complete")
})

test.each([0, 1])("a selection that moves the cursor by %i and closes a picker with no columns left discards its summoned words", async (moved) => {
  const fixture = await setup("please please comp", 20, false, () => false, 4, "Ctrl+Y")
  spyOn(fixture.predictor, "candidates").mockImplementation((_query, _limit, summoned) =>
    summoned ? [{ word: "complete", suffix: "lete", confidence: 0.1 }] : [])
  fixture.ghost.invalidate()
  await fixture.renderOnce()
  expect(fixture.ghost.summon()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.ghost.pickerVisible()).toBe(true)
  fixture.view.selected = true
  fixture.editor.cursorOffset -= moved
  fixture.editor.requestRender()
  await fixture.renderOnce()
  expect(fixture.ghost.visible()).toBe(false)
  fixture.view.selected = false
  fixture.editor.gotoBufferEnd()
  fixture.resize(60, 8)
  fixture.editor.parent!.width = 60
  await fixture.renderOnce()
  expect(fixture.ghost.visible()).toBe(false)
  expect(fixture.captureCharFrame()).not.toContain("complete")
})

test("a next-word picker closed by shrinking to no columns left does not reopen", async () => {
  const fixture = await setup("please please now ", 60, false, () => false, 5, "Ctrl+Y")
  spyOn(fixture.predictor, "candidates").mockImplementation((_query, _limit, summoned) => summoned ? [
    { word: "complete", suffix: "complete", confidence: 0.1 },
    { word: "compare", suffix: "compare", confidence: 0.1 },
  ] : [])
  fixture.ghost.invalidate()
  await fixture.renderOnce()
  expect(fixture.ghost.summon()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.ghost.pickerVisible()).toBe(true)
  for (const width of [20, 60]) {
    fixture.resize(width, 8)
    fixture.editor.parent!.width = width
    await fixture.renderOnce()
    if (width === 20) expect(fixture.editor.visualCursor.visualCol).toBe(fixture.editor.width)
    expect(fixture.ghost.visible()).toBe(false)
    expect(fixture.captureCharFrame()).not.toContain("comp")
  }
})

test("the inline counter matches cycling when a word is too wide for the picker", async () => {
  const fixture = await setup("comp", 24, false, () => true, 6, "Ctrl+Y")
  spyOn(fixture.predictor, "candidates").mockReturnValue([
    { word: "compartmentalization", suffix: "artmentalization", confidence: 0.4 },
    { word: "complete", suffix: "lete", confidence: 0.3 },
    { word: "compare", suffix: "are", confidence: 0.3 },
  ])
  fixture.ghost.invalidate()
  await fixture.renderOnce()
  expect(fixture.ghost.summon()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).toContain("› complete")
  expect(fixture.ghost.dismiss()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).toContain("complete  1/2")
  expect(fixture.ghost.cycle(-1)).toBe(true)
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).toContain("› compare")
  expect(fixture.ghost.dismiss()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).toContain("compare  2/2")
})

test("summon falls through when no columns are left and the picker has no room", async () => {
  const fixture = await setup("please comp", 13, false, () => false, 1, "Ctrl+Y")
  expect(fixture.ghost.visible()).toBe(false)
  expect(fixture.ghost.summon()).toBe(false)
  expect(fixture.ghost.visible()).toBe(false)
})

test("a resize invalidates a painted suggestion until the next redraw", async () => {
  const fixture = await setup("please please comp", 40, false, () => false, 4, "Ctrl+Y")
  fixture.resize(20, 8)
  await fixture.renderOnce()
  expect(fixture.ghost.visible()).toBe(false)
  expect(fixture.ghost.summon()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.ghost.pickerVisible()).toBe(true)
  fixture.resize(40, 8)
  expect(fixture.ghost.visible()).toBe(false)
  expect(fixture.ghost.accept()).toBe(false)
  expect(fixture.ghost.dismiss()).toBe(false)
  expect(fixture.ghost.cycle(1)).toBe(false)
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).toContain("please please complete")
  fixture.resize(22, 8)
  expect(fixture.ghost.accept()).toBe(false)
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).toContain("please please compl…")
  expect(fixture.ghost.accept()).toBe(true)
  expect(fixture.editor.plainText).toBe("please please complete")
})

test.each([0, 2])("the picker leaves out a word too wide for its box when it ranks at %i", async (rank) => {
  const fixture = await setup("please comp", 17, false, () => true, 6, "Ctrl+Y")
  const predictions = [
    { word: "complete", suffix: "lete", confidence: 0.4 },
    { word: "compare", suffix: "are", confidence: 0.3 },
  ]
  predictions.splice(rank, 0, { word: "complication", suffix: "lication", confidence: 0.3 })
  spyOn(fixture.predictor, "candidates").mockReturnValue(predictions)
  fixture.ghost.invalidate()
  await fixture.renderOnce()
  expect(fixture.ghost.summon()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.ghost.pickerVisible()).toBe(true)
  expect(fixture.captureCharFrame()).toContain("› complete")
  expect(fixture.captureCharFrame()).not.toContain("complication")
  for (const selected of ["› compare", "› complete"]) {
    expect(fixture.ghost.cycle(1)).toBe(true)
    await fixture.renderOnce()
    expect(fixture.captureCharFrame()).toContain(selected)
  }
  expect(fixture.ghost.accept()).toBe(true)
  expect(fixture.editor.plainText).toBe("please complete")
})

test("a one-item picker absorbs Up, Down and summon without a move hint", async () => {
  const fixture = await setup("please please please comp", 27, false, () => false, 5, "Ctrl+Y")
  const commands = completionLayer(resolveOptions({ summonKeys: ["ctrl+y"] }), () => fixture.ghost).commands!
  const arrows = commands.filter((command) => command.bind === "down" || command.bind === "up")
  expect(arrows).toHaveLength(2)
  for (const arrow of arrows) expect(arrow.run()).toBe(false)
  expect(fixture.ghost.summon()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.ghost.pickerVisible()).toBe(true)
  expect(fixture.captureCharFrame()).toContain("Tab accept")
  expect(fixture.captureCharFrame()).not.toContain("move")
  for (const command of [...arrows, commands.find((command) => command.id === "quill.summon")!]) {
    expect(command.run()).toBeUndefined()
    await fixture.renderOnce()
    expect(fixture.ghost.pickerVisible()).toBe(true)
  }
  expect(fixture.editor.plainText).toBe("please please please comp")
})

test("screen clipping and resize before repaint invalidate visible acceptance", async () => {
  const fixture = await setup()
  fixture.resize(12, 8)
  expect(fixture.ghost.visible()).toBe(false)
  expect(fixture.ghost.accept()).toBe(false)
  await fixture.renderOnce()
  expect(fixture.ghost.visible()).toBe(false)
  expect(fixture.ghost.dismiss()).toBe(false)
  expect(fixture.editor.plainText).toBe("please comp")
})

test.each(["😊", "漢字", "e\u0301"])("Unicode attachment offsets and metadata survive insertion: %s", async (prefix) => {
  const fixture = await setup(`${prefix} [Image 1] please comp`)
  const start = fixture.editor.editBuffer.measureText(`${prefix} `)
  const metadata = { attachment: "synthetic-image", source: { type: "image" } }
  const mark = fixture.editor.extmarks.create({ start, end: start + 9, virtual: true, metadata, data: { label: "Image 1" } })
  const marks = fixture.editor.extmarks.getAll()
  await fixture.renderOnce()
  expect(fixture.ghost.accept()).toBe(true)
  expect(fixture.editor.plainText).toBe(`${prefix} [Image 1] please complete`)
  expect(fixture.editor.extmarks.getAll()).toEqual(marks)
  expect(fixture.editor.extmarks.getMetadataFor(mark)).toEqual(metadata)
  expect(fixture.editor.undo()).toBe(true)
  expect(fixture.editor.plainText).toBe(`${prefix} [Image 1] please comp`)
  expect(fixture.editor.extmarks.getAll()).toEqual(marks)
  expect(fixture.editor.redo()).toBe(true)
  expect(fixture.editor.extmarks.getMetadataFor(mark)).toEqual(metadata)
  fixture.editor.cursorOffset = start + 2
  await fixture.renderOnce()
  expect(fixture.ghost.visible()).toBe(false)
})

test("wrapped, scrolled and resized cursor rows clip a ghost that does not fit", async () => {
  const fixture = await setup("first line\nsecond line\nthird line\nplease comp", 30)
  expect(fixture.editor.visualCursor.visualRow).toBeLessThan(fixture.editor.height)
  expect(fixture.captureCharFrame()).toContain("please complete")
  fixture.resize(16, 8)
  fixture.editor.parent!.width = 16
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).toContain("please comple…")
  fixture.resize(30, 8)
  fixture.editor.parent!.width = 30
  await fixture.renderOnce()
  expect(fixture.ghost.visible()).toBe(true)
  fixture.editor.setText("please please please please comp")
  fixture.editor.gotoBufferEnd()
  await fixture.renderOnce()
  expect(fixture.editor.visualCursor.logicalCol).toBeGreaterThan(fixture.editor.width)
  expect(fixture.captureCharFrame()).toContain("complete")
  expect(fixture.ghost.accept()).toBe(true)
  expect(fixture.editor.plainText).toBe("please please please please complete")
})

test("public selected-word insertion cannot provide single-step correction undo", async () => {
  const fixture = await setup("please cmplete")
  fixture.editor.setSelection(7, 14)
  expect(fixture.editor.getSelectedText()).toBe("cmplete")
  fixture.editor.insertText("complete")
  await fixture.renderOnce()
  expect(fixture.editor.plainText).toBe("please complete")
  expect(fixture.editor.undo()).toBe(true)
  expect(fixture.editor.plainText).toBe("please ")
  expect(fixture.editor.undo()).toBe(true)
  expect(fixture.editor.plainText).toBe("please cmplete")
})

test("uses Ghost's exact muted RGB and 0.55 alpha multiplier", () => {
  const muted = RGBA.fromValues(0.2, 0.4, 0.6, 0.8)
  const ghost = dimGhostColor(muted)
  expect(ghost.r).toBeCloseTo(muted.r)
  expect(ghost.g).toBeCloseTo(muted.g)
  expect(ghost.b).toBeCloseTo(muted.b)
  expect(ghost.a).toBeCloseTo(muted.a * 0.55)
})

test("Unicode insertion offsets work after emoji, wide characters, and combining marks", async () => {
  for (const text of ["😊 漢字 comp", "please re\u0301", "café comp"]) {
    const fixture = await setup(text)
    expect(fixture.ghost.visible()).toBe(true)
    expect(fixture.ghost.accept()).toBe(true)
    expect(fixture.editor.plainText).toBe(text.startsWith("please") ? "please re\u0301viser" : `${text}lete`)
  }
})

test("insertion preserves host content callbacks and never submits", async () => {
  const fixture = await setup()
  let changed = 0
  let submitted = 0
  const onContentChange = () => { changed++ }
  const onSubmit = () => { submitted++ }
  fixture.editor.onContentChange = onContentChange
  fixture.editor.onSubmit = onSubmit
  expect(fixture.ghost.accept()).toBe(true)
  await fixture.renderOnce()
  expect(changed).toBeGreaterThan(0)
  expect(submitted).toBe(0)
  expect(fixture.editor.onContentChange).toBe(onContentChange)
  expect(fixture.editor.onSubmit).toBe(onSubmit)
  expect(fixture.editor.undo()).toBe(true)
  expect(fixture.editor.plainText).toBe("please comp")
})

test("Escape hides an unchanged ghost and editing makes a new suggestion eligible", async () => {
  const fixture = await setup()
  expect(fixture.ghost.dismiss()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.ghost.visible()).toBe(false)
  expect(fixture.captureCharFrame()).not.toContain("please complete")
  fixture.editor.insertText("l")
  await fixture.renderOnce()
  expect(fixture.ghost.visible()).toBe(true)
  expect(fixture.ghost.accept()).toBe(true)
  expect(fixture.editor.plainText).toBe("please complete")
})

test.each(["normal", "mode", "selected", "enabled", "focused"] as const)("falls through when composer eligibility changes: %s", async (field) => {
  const fixture = await setup()
  if (field === "mode") fixture.view.mode = "dialog"
  else if (field === "focused") fixture.view.focused = undefined
  else if (field === "selected") fixture.view.selected = true
  else fixture.view[field] = false
  expect(fixture.ghost.accept()).toBe(false)
  expect(fixture.editor.plainText).toBe("please comp")
  await fixture.renderOnce()
  expect(fixture.ghost.visible()).toBe(false)
})

test("does not override host autocomplete, extmarks, selections, or empty-composer hints", async () => {
  const fixture = await setup()
  fixture.editor.traits = { capture: ["tab", "navigate"] }
  expect(eligibleComposer(fixture.view)).toBe(false)
  expect(fixture.ghost.accept()).toBe(false)
  fixture.editor.traits = {}
  fixture.editor.setSelection(0, 2)
  expect(fixture.ghost.accept()).toBe(false)
  fixture.editor.clearSelection()
  fixture.editor.setText("")
  fixture.editor.placeholder = "Ghost owns this hint"
  await fixture.renderOnce()
  expect(fixture.editor.placeholder).toBe("Ghost owns this hint")
  expect(fixture.ghost.visible()).toBe(false)
})

test("predicts after an attachment placeholder and keeps its extmark intact", async () => {
  const fixture = await setup("[Image 1] please comp")
  const mark = fixture.editor.extmarks.create({ start: 0, end: 9, virtual: true })
  await fixture.renderOnce()
  expect(fixture.ghost.visible()).toBe(true)
  expect(fixture.ghost.accept()).toBe(true)
  expect(fixture.editor.plainText).toBe("[Image 1] please complete")
  expect(fixture.editor.extmarks.getAll().map(({ id, start, end }) => ({ id, start, end }))).toEqual([{ id: mark, start: 0, end: 9 }])
})

test("predicts after an attachment placeholder on a later line", async () => {
  const fixture = await setup("first line\n[Image 1] please comp")
  fixture.editor.extmarks.create({ start: 11, end: 20, virtual: true })
  await fixture.renderOnce()
  expect(fixture.ghost.accept()).toBe(true)
  expect(fixture.editor.plainText).toBe("first line\n[Image 1] please complete")
})

test("never completes inside or against an attachment placeholder", async () => {
  const fixture = await setup("[Image 1]")
  fixture.editor.extmarks.create({ start: 0, end: 9, virtual: true })
  await fixture.renderOnce()
  expect(fixture.ghost.visible()).toBe(false)
  expect(fixture.ghost.accept()).toBe(false)
  fixture.editor.insertText(" ")
  await fixture.renderOnce()
  expect(fixture.ghost.visible()).toBe(false)

  const covered = await setup("please comp")
  covered.editor.extmarks.create({ start: 7, end: 11 })
  await covered.renderOnce()
  expect(covered.ghost.visible()).toBe(false)
  expect(covered.ghost.accept()).toBe(false)
  expect(covered.editor.plainText).toBe("please comp")
})

test("never rewrites the draft with typo replacements while extmarks exist", async () => {
  const fixture = await setup("[Image 1] please cmplete")
  const mark = fixture.editor.extmarks.create({ start: 0, end: 9, virtual: true })
  await fixture.renderOnce()
  expect(fixture.ghost.visible()).toBe(false)
  expect(fixture.ghost.accept()).toBe(false)
  expect(fixture.editor.plainText).toBe("[Image 1] please cmplete")
  expect(fixture.editor.extmarks.getAll().map(({ id }) => id)).toEqual([mark])
})

test("a mark created after painting stops acceptance of a replacement", async () => {
  const fixture = await setup("please cmplete")
  expect(fixture.ghost.visible()).toBe(true)
  fixture.editor.extmarks.create({ start: 0, end: 2 })
  expect(fixture.ghost.accept()).toBe(false)
  expect(fixture.editor.plainText).toBe("please cmplete")
})

test("normal host Tab capture does not suppress word suggestions", async () => {
  const fixture = await setup()
  fixture.editor.traits = { capture: ["tab"], suspend: true }
  await fixture.renderOnce()
  expect(fixture.ghost.visible()).toBe(true)
  expect(fixture.ghost.accept()).toBe(true)
})

test("paints and inserts a context-ranked next word while preserving the trailing space", async () => {
  const fixture = await setup("please run ")
  const model = new PersonalModel()
  model.observe([{ id: "1", text: "please run tests" }, { id: "2", text: "please run tests" }])
  fixture.predictor.setPersonal(model.snapshot())
  fixture.ghost.invalidate()
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).toContain("please run tests")
  expect(fixture.editor.plainText).toBe("please run ")
  expect(fixture.ghost.accept()).toBe(true)
  expect(fixture.editor.plainText).toBe("please run tests")
})

test("stale text, moved cursors, and teardown never insert a suggestion", async () => {
  const fixture = await setup()
  fixture.editor.moveCursorLeft()
  expect(fixture.ghost.accept()).toBe(false)
  await fixture.renderOnce()
  expect(fixture.ghost.visible()).toBe(false)
  fixture.editor.gotoBufferEnd()
  await fixture.renderOnce()
  fixture.editor.insertText("x")
  expect(fixture.ghost.accept()).toBe(false)
  fixture.ghost.dispose()
  expect(fixture.ghost.accept()).toBe(false)
  fixture.editor.destroy()
  fixture.ghost.dispose()
})

test("dismissal falls through after a cursor move before rendering", async () => {
  const fixture = await setup()
  fixture.editor.moveCursorLeft()
  expect(fixture.ghost.dismiss()).toBe(false)
  fixture.editor.gotoBufferEnd()
  expect(fixture.ghost.visible()).toBe(true)
  expect(fixture.ghost.dismiss()).toBe(true)
})

test("hides and refuses a completion when no columns are left", async () => {
  const fixture = await setup("please comp", 13)
  expect(fixture.captureCharFrame()).not.toContain("…")
  expect(fixture.ghost.visible()).toBe(false)
  expect(fixture.ghost.accept()).toBe(false)
  expect(fixture.editor.plainText).toBe("please comp")
})

test("shows a suggestion that exactly fills the cursor row", async () => {
  const fixture = await setup("please comp", 17)
  expect(fixture.captureCharFrame()).toContain("please complete")
  expect(fixture.ghost.accept()).toBe(true)
})

test("hides a typo replacement that does not fit the cursor row", async () => {
  const fixture = await setup("please cmplete", 20)
  expect(fixture.ghost.visible()).toBe(false)
  expect(fixture.ghost.accept()).toBe(false)
  expect(fixture.editor.plainText).toBe("please cmplete")
})

test("paints and accepts a typo replacement on the current word with single-step undo", async () => {
  const fixture = await setup("please cmplete")
  expect(fixture.captureCharFrame()).toContain("please cmplete → complete")
  expect(fixture.editor.plainText).toBe("please cmplete")
  expect(fixture.ghost.visible()).toBe(true)
  expect(fixture.ghost.accept()).toBe(true)
  expect(fixture.editor.plainText).toBe("please complete")
  expect(fixture.editor.undo()).toBe(true)
  expect(fixture.editor.plainText).toBe("please cmplete")
})

test("sticky continuation keeps the shown word first without duplicating it in the cycle list", async () => {
  const testing = await createTestRenderer({ width: 60, height: 8 })
  cleanups.push(() => testing.renderer.destroy())
  const parent = new BoxRenderable(testing.renderer, { id: "composer", width: 60, height: 4, paddingLeft: 2, paddingTop: 1 })
  const editor = new TextareaRenderable(testing.renderer, { id: "input", width: "100%", height: 2 })
  parent.add(editor)
  testing.renderer.root.add(parent)
  editor.setText("please co")
  editor.gotoBufferEnd()
  editor.focus()
  const view: Composer = { editor, normal: true, focused: editor, mode: "base", selected: false, enabled: true }
  const complete = { suffix: "mplete", word: "complete", confidence: 0.9 }
  const compare = { suffix: "mpare", word: "compare", confidence: 0.8 }
  const predictor = {
    modelRevision: 1,
    grammar: proseGrammar,
    candidates: (query: { prefix: string }) => query.prefix === "co" ? [complete, compare] : [{ ...compare, suffix: "pare" }, { ...complete, suffix: "plete" }],
  } as unknown as WordPredictor
  const ghost = new ComposerGhost(editor, predictor, () => view, () => RGBA.fromHex("#888888"), testing.renderer)
  cleanups.push(() => ghost.dispose())
  await testing.renderOnce()
  expect(testing.captureCharFrame()).toContain("please complete")
  editor.insertText("m")
  await testing.renderOnce()
  expect(testing.captureCharFrame()).toContain("please complete")
  expect(ghost.cycle(1)).toBe(true)
  await testing.renderOnce()
  expect(testing.captureCharFrame()).toContain("please compare")
  expect(ghost.cycle(1)).toBe(true)
  await testing.renderOnce()
  expect(testing.captureCharFrame()).toContain("please complete")
})

test("picker background stays opaque on transparent and light themes", () => {
  const dark = RGBA.fromHex("#222222")
  const lightText = RGBA.fromHex("#eeeeee")
  const darkText = RGBA.fromHex("#222222")
  const light = RGBA.fromHex("#fafafa")
  const none = RGBA.fromValues(0, 0, 0, 0)
  expect(opaqueBackground([dark, light], lightText)).toEqual(dark)
  expect(opaqueBackground([none, light], darkText)).toEqual(light)
  const transparentOnDark = opaqueBackground([none, none], lightText)
  const transparentOnLight = opaqueBackground([none, none], darkText)
  expect(transparentOnDark.a).toBe(1)
  expect(transparentOnLight.a).toBe(1)
  expect(transparentOnDark.r).toBeLessThan(0.2)
  expect(transparentOnLight.r).toBeGreaterThan(0.9)
  const translucent = opaqueBackground([RGBA.fromValues(0.5, 0.5, 0.5, 0.5)], darkText)
  expect(translucent.a).toBe(1)
  expect(translucent.r).toBeGreaterThan(0.5)
})

async function pickerFixture() {
  const fixture = await setup("漢字 CoMp", 60, false, () => false, 5, "Ctrl+Y")
  spyOn(fixture.predictor, "candidates").mockReturnValue([
    { word: "complete", suffix: "lete", confidence: 0.6 },
    { word: "compare", suffix: "Compare", confidence: 0.4, replace: 4 },
  ])
  fixture.ghost.invalidate()
  await fixture.renderOnce()
  expect(fixture.ghost.summon()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.ghost.pickerVisible()).toBe(true)
  return fixture
}

test("a second summon press cycles while the picker is drawn", async () => {
  const fixture = await pickerFixture()
  expect(fixture.captureCharFrame()).toContain("› CoMplete")
  expect(fixture.ghost.summon()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.ghost.pickerVisible()).toBe(true)
  expect(fixture.captureCharFrame()).toContain("› Compare")
  expect(fixture.editor.plainText).toBe("漢字 CoMp")
})

test("a scroll between paint and keypress hides the picker from the arrow commands", async () => {
  const fixture = await pickerFixture()
  const down = completionLayer(resolveOptions({}), () => fixture.ghost).commands!.find((command) => command.bind === "down")!
  expect((down.enabled as () => boolean)()).toBe(true)
  const real = fixture.editor.visualCursor
  Object.defineProperty(fixture.editor, "visualCursor", { value: { ...real, visualRow: real.visualRow + 1 }, configurable: true })
  expect(fixture.ghost.pickerVisible()).toBe(false)
  expect((down.enabled as () => boolean)()).toBe(false)
  expect(down.run()).toBe(false)
  delete (fixture.editor as unknown as Record<string, unknown>).visualCursor
  expect(fixture.ghost.pickerVisible()).toBe(true)
})

test("summon before the first repaint acts on the fitting automatic candidates", async () => {
  const fixture = await setup("please lo", 60, false, () => false, 7, "Ctrl+Y")
  const model = new PersonalModel()
  model.observe(["local", "locally", "location"].flatMap((word) =>
    [1, 2, 3, 4, 5, 6].map((number) => ({ id: `${word}:${number}`, text: `please ${word}` }))))
  fixture.predictor.setPersonal(model.snapshot())
  fixture.editor.insertText("c")
  expect(fixture.ghost.visible()).toBe(false)
  expect(fixture.ghost.summon()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.ghost.pickerVisible()).toBe(true)
  expect(fixture.editor.plainText).toBe("please loc")
})

test("summon before repaint without alternatives still falls through", async () => {
  const fixture = await setup("please comp", 60, false, () => false, 7, "Ctrl+Y")
  fixture.editor.insertText("l")
  expect(fixture.ghost.visible()).toBe(false)
  expect(fixture.ghost.summon()).toBe(false)
})

test("a contraction replacement is not offered mid-draft when attachments are present", async () => {
  const fixture = await setup("[Image 1] please cant", 60, true)
  fixture.editor.extmarks.create({ start: 0, end: 9, virtual: true })
  const model = new PersonalModel()
  model.observe(["please can't", "please can't", "please can't"].map((text, id) => ({ text, id: String(id) })))
  fixture.predictor.setPersonal(model.snapshot())
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).not.toContain("→")
  expect(fixture.ghost.accept()).toBe(fixture.ghost.visible())
  expect(fixture.editor.plainText).not.toContain("can't")
})

test("unchanged redraw skips prefix conversion and scans extmarks once", async () => {
  const fixture = await setup("😊 [Image 1] please comp")
  const start = fixture.editor.editBuffer.measureText("😊 ")
  fixture.editor.extmarks.create({ start, end: start + 9, virtual: true })
  await fixture.renderOnce()
  const range = spyOn(fixture.editor.editBuffer, "getTextRange")
  const marks = spyOn(fixture.editor.extmarks, "getAll")
  await fixture.renderOnce()
  expect(range).not.toHaveBeenCalled()
  expect(marks).toHaveBeenCalledTimes(1)
  expect(fixture.ghost.visible()).toBe(true)
  fixture.editor.cursorOffset = start + 2
  await fixture.renderOnce()
  expect(range).toHaveBeenCalled()
  expect(fixture.ghost.visible()).toBe(false)
  range.mockRestore()
  marks.mockRestore()
})

test("usage counts each painted suggestion once and acceptance savings only on insert", async () => {
  const usage: Usage = { shown: 0, accepted: 0, dismissed: 0, saved: 0 }
  const fixture = await setup("please comp", 60, false, () => false, 1, undefined, () => usage)
  expect(usage).toEqual({ shown: 1, accepted: 0, dismissed: 0, saved: 0 })
  await fixture.renderOnce()
  await fixture.renderOnce()
  expect(usage.shown).toBe(1)
  expect(fixture.ghost.accept()).toBe(true)
  expect(usage).toEqual({ shown: 1, accepted: 1, dismissed: 0, saved: 3 })
  expect(fixture.ghost.accept()).toBe(false)
  expect(usage.accepted).toBe(1)
})

test("usage does not recount a candidate when cycling back through the picker", async () => {
  const usage: Usage = { shown: 0, accepted: 0, dismissed: 0, saved: 0 }
  const fixture = await setup("please comp", 60, false, () => true, 5, "Ctrl+Y", () => usage)
  spyOn(fixture.predictor, "candidates").mockReturnValue([
    { word: "complete", suffix: "lete", confidence: 0.6 },
    { word: "compare", suffix: "are", confidence: 0.4 },
  ])
  fixture.ghost.invalidate()
  await fixture.renderOnce()
  const base = usage.shown
  expect(fixture.ghost.summon()).toBe(true)
  await fixture.renderOnce()
  expect(usage.shown).toBe(base)
  expect(fixture.ghost.cycle(1)).toBe(true)
  await fixture.renderOnce()
  expect(usage.shown).toBe(base + 1)
  expect(fixture.ghost.cycle(1)).toBe(true)
  await fixture.renderOnce()
  expect(usage.shown).toBe(base + 1)
  expect(usage.accepted).toBe(0)
})

test("usage is not counted while the callback returns undefined", async () => {
  const usage: Usage = { shown: 0, accepted: 0, dismissed: 0, saved: 0 }
  let priv = true
  const fixture = await setup("please comp", 60, false, () => false, 1, undefined, () => priv ? undefined : usage)
  await fixture.renderOnce()
  expect(usage.shown).toBe(0)
  expect(fixture.ghost.accept()).toBe(true)
  expect(usage).toEqual({ shown: 0, accepted: 0, dismissed: 0, saved: 0 })
  priv = false
  fixture.editor.setText("please comp")
  fixture.editor.gotoBufferEnd()
  fixture.ghost.invalidate()
  await fixture.renderOnce()
  expect(usage.shown).toBe(1)
})

test("a replacement with no net gain saves nothing but still counts as accepted", async () => {
  const usage: Usage = { shown: 0, accepted: 0, dismissed: 0, saved: 0 }
  const fixture = await setup("please cmplete", 60, false, () => false, 1, undefined, () => usage)
  expect(usage.shown).toBe(1)
  expect(fixture.ghost.accept()).toBe(true)
  expect(usage).toEqual({ shown: 1, accepted: 1, dismissed: 0, saved: 0 })
})

test("usage separates typo fixes, completions and next words and counts dismissals", async () => {
  for (const [text, kind] of [["please cmplete", "typo"], ["please comp", "completion"]] as const) {
    const counts: UsageCounts = {}
    const fixture = await setup(text, 60, false, () => false, 1, undefined, (kind) => usageFor(counts, kind))
    expect(counts).toEqual({ [kind]: { shown: 1, accepted: 0, dismissed: 0, saved: 0 } })
    expect(fixture.ghost.dismiss()).toBe(true)
    expect(fixture.ghost.dismiss()).toBe(false)
    expect(counts[kind]?.dismissed).toBe(1)
  }
  const counts: UsageCounts = {}
  const fixture = await setup("please ", 60, false, () => false, 1, undefined, (kind) => usageFor(counts, kind))
  spyOn(fixture.predictor, "candidates").mockReturnValue([{ word: "run", suffix: "run", confidence: 0.6 }])
  fixture.ghost.invalidate()
  await fixture.renderOnce()
  expect(counts.next?.shown).toBe(1)
})

async function phraseSetup(text: string, width = 60, phrases = true, usage?: (kind: UsageKind) => Usage | undefined, top = 1) {
  const testing = await createTestRenderer({ width, height: 8 })
  cleanups.push(() => testing.renderer.destroy())
  const parent = new BoxRenderable(testing.renderer, { id: "composer", width, height: Math.max(4, top + 3), paddingLeft: 2, paddingTop: top })
  const editor = new TextareaRenderable(testing.renderer, { id: "input", width: "100%", height: 2, wrapMode: "word" })
  parent.add(editor)
  testing.renderer.root.add(parent)
  editor.setText(text)
  editor.gotoBufferEnd()
  editor.focus()
  const view: Composer = { editor, normal: true, focused: editor, mode: "base", selected: false, enabled: true }
  const predictor = new WordPredictor([])
  const model = new PersonalModel()
  model.observe(Array.from({ length: 6 }, (_, index) => ({ id: String(index), text: "please run the tests today" })))
  predictor.setPersonal(model.snapshot())
  const ghost = new ComposerGhost(editor, predictor, () => view, () => RGBA.fromHex("#888888"), testing.renderer, false, undefined, undefined, usage, phrases)
  cleanups.push(() => ghost.dispose())
  await testing.renderOnce()
  return { ...testing, editor, ghost, view, predictor }
}

test("phrase mode paints up to two confident extra words, Right takes one word and acceptPhrase takes all", async () => {
  const off = await phraseSetup("please ru", 60, false)
  expect(off.captureCharFrame()).toContain("please run")
  expect(off.captureCharFrame()).not.toContain("please run the")
  const word = await phraseSetup("please ru")
  expect(word.captureCharFrame()).toContain("please run the tests")
  expect(word.ghost.accept()).toBe(true)
  expect(word.editor.plainText).toBe("please run")
  const phrase = await phraseSetup("please ru")
  expect(phrase.ghost.acceptPhrase()).toBe(true)
  expect(phrase.editor.plainText).toBe("please run the tests")
  expect(phrase.editor.undo()).toBe(true)
  expect(phrase.editor.plainText).toBe("please ru")
})

test("phrase mode counts one acceptance with every inserted character", async () => {
  const usage: Usage = { shown: 0, accepted: 0, dismissed: 0, saved: 0 }
  const fixture = await phraseSetup("please ru", 60, true, () => usage)
  expect(fixture.ghost.acceptPhrase()).toBe(true)
  expect(usage).toEqual({ shown: 1, accepted: 1, dismissed: 0, saved: "n the tests".length - 1 })
})

test("phrase mode falls back to fewer words when the whole phrase does not fit", async () => {
  const fixture = await phraseSetup("please ru", 17)
  const frame = fixture.captureCharFrame()
  expect(frame).toContain("please run the")
  expect(frame).not.toContain("tests")
  expect(fixture.ghost.acceptPhrase()).toBe(true)
  expect(fixture.editor.plainText).toBe("please run the")
})

test("phrase acceptance never inserts text that is no longer visible after a resize", async () => {
  const fixture = await phraseSetup("please ru")
  expect(fixture.captureCharFrame()).toContain("please run the tests")
  fixture.renderer.resize(17, 8)
  expect(fixture.ghost.acceptPhrase()).toBe(false)
  expect(fixture.editor.plainText).toBe("please ru")
  await fixture.renderOnce()
  expect(fixture.ghost.acceptPhrase()).toBe(true)
  expect(fixture.editor.plainText).not.toContain("tests")
})

test("phrase mode stays out of shell, replacement, marked, cycling and summoned suggestions", async () => {
  const shell = await phraseSetup("please ru")
  shell.view.shell = true
  await shell.renderOnce()
  expect(shell.captureCharFrame()).not.toContain("run the")
  expect(shell.ghost.acceptPhrase()).toBe(true)
  expect(shell.editor.plainText).toBe("please run")
  const marked = await phraseSetup("please ru")
  const start = marked.editor.editBuffer.measureText("please ru")
  marked.editor.extmarks.create({ start, end: start, virtual: true })
  await marked.renderOnce()
  expect(marked.ghost.visible()).toBe(true)
  expect(marked.captureCharFrame()).toContain("please run")
  expect(marked.captureCharFrame()).not.toContain("run the")
  expect(marked.ghost.acceptPhrase()).toBe(true)
  expect(marked.editor.plainText).toBe("please run")
  const summoned = await phraseSetup("please ru")
  summoned.ghost.dismiss()
  expect(summoned.ghost.summon()).toBe(true)
  await summoned.renderOnce()
  expect(summoned.captureCharFrame()).toContain("please run")
  expect(summoned.captureCharFrame()).not.toContain("run the")
  expect(summoned.ghost.acceptPhrase()).toBe(true)
  expect(summoned.editor.plainText).toBe("please run")
})

test("phrase mode never extends a replacement or a cycled alternative", async () => {
  const typo = await phraseSetup("please rnu")
  expect(typo.captureCharFrame()).not.toContain("the tests")
  expect(typo.ghost.acceptPhrase()).toBe(true)
  expect(typo.editor.plainText).not.toContain("the tests")
  const testing = await createTestRenderer({ width: 60, height: 8 })
  cleanups.push(() => testing.renderer.destroy())
  const parent = new BoxRenderable(testing.renderer, { id: "composer", width: 60, height: 4, paddingLeft: 2, paddingTop: 1 })
  const editor = new TextareaRenderable(testing.renderer, { id: "input", width: "100%", height: 2, wrapMode: "word" })
  parent.add(editor)
  testing.renderer.root.add(parent)
  editor.setText("please ru")
  editor.gotoBufferEnd()
  editor.focus()
  const view: Composer = { editor, normal: true, focused: editor, mode: "base", selected: false, enabled: true }
  const model = new PersonalModel()
  model.observe([
    ...Array.from({ length: 8 }, (_, index) => ({ id: `a${index}`, text: "please run the tests today" })),
    ...Array.from({ length: 6 }, (_, index) => ({ id: `b${index}`, text: "please rule" })),
  ])
  const predictor = new WordPredictor([])
  predictor.setPersonal(model.snapshot())
  const real = predictor.candidates.bind(predictor)
  const candidates = spyOn(predictor, "candidates").mockImplementation((query, limit, summoned, allow) =>
    query.prefix === "ru" && !query.next
      ? [{ word: "run", suffix: "n", confidence: 0.9 }, { word: "rule", suffix: "le", confidence: 0.8 }]
      : real(query, limit, summoned, allow))
  cleanups.push(() => candidates.mockRestore())
  const ghost = new ComposerGhost(editor, predictor, () => view, () => RGBA.fromHex("#888888"), testing.renderer, false, undefined, undefined, undefined, true)
  cleanups.push(() => ghost.dispose())
  await testing.renderOnce()
  expect(testing.captureCharFrame()).toContain("run the tests")
  expect(ghost.canCycle()).toBe(true)
  expect(ghost.cycle(1)).toBe(true)
  await testing.renderOnce()
  expect(testing.captureCharFrame()).toContain("please rule")
  expect(testing.captureCharFrame()).not.toContain("the tests")
  expect(ghost.acceptPhrase()).toBe(true)
  expect(editor.plainText).toBe("please rule")
})

test("phrase mode stays silent for all-caps prefixes and continuations", async () => {
  for (const text of ["PLEASE RU", "PLEASE ", "please RU", "PLEASE R", "THIS IS A PLEASE R", "PLEASE A R"]) {
    const fixture = await phraseSetup(text)
    expect(fixture.captureCharFrame(), text).not.toContain("the tests")
    if (fixture.ghost.visible()) {
      expect(fixture.ghost.acceptPhrase()).toBe(true)
      expect(fixture.editor.plainText, text).not.toContain("the tests")
    }
  }
  const normal = await phraseSetup("I please ru")
  expect(normal.captureCharFrame()).toContain("run the tests")
})

test("phrase mode does not extend a completion in the middle of a draft", async () => {
  const testing = await createTestRenderer({ width: 60, height: 8 })
  cleanups.push(() => testing.renderer.destroy())
  const parent = new BoxRenderable(testing.renderer, { id: "composer", width: 60, height: 4, paddingLeft: 2, paddingTop: 1 })
  const editor = new TextareaRenderable(testing.renderer, { id: "input", width: "100%", height: 2, wrapMode: "word" })
  parent.add(editor)
  testing.renderer.root.add(parent)
  editor.setText("please ru\nand more")
  editor.editBuffer.setCursor(0, "please ru".length)
  editor.focus()
  const view: Composer = { editor, normal: true, focused: editor, mode: "base", selected: false, enabled: true }
  const model = new PersonalModel()
  model.observe(Array.from({ length: 6 }, (_, index) => ({ id: String(index), text: "please run the tests today" })))
  const predictor = new WordPredictor([])
  predictor.setPersonal(model.snapshot())
  const ghost = new ComposerGhost(editor, predictor, () => view, () => RGBA.fromHex("#888888"), testing.renderer, true, undefined, undefined, undefined, true)
  cleanups.push(() => ghost.dispose())
  await testing.renderOnce()
  expect(testing.captureCharFrame()).toContain("please run")
  expect(testing.captureCharFrame()).not.toContain("the tests")
  expect(ghost.acceptPhrase()).toBe(true)
  expect(editor.plainText).toBe("please run\nand more")
})

test("phrase mode is off by default and leaves single-word acceptance untouched", async () => {
  const fixture = await phraseSetup("please ru", 60, false)
  expect(fixture.ghost.acceptPhrase()).toBe(true)
  expect(fixture.editor.plainText).toBe("please run")
})

test("phrase tails reject hidden continuation characters", () => {
  const predictor = {
    grammar: proseGrammar,
    candidates: () => [{ word: "x\u1160", suffix: "x\u1160", confidence: 0.99 }],
    support: () => 5,
  } as unknown as WordPredictor
  expect(phraseTail(predictor, "run ", { word: "run", suffix: "n", confidence: 0.9 })).toBe("")
})

test("Right never inserts a chunk that renders with zero width", async () => {
  for (const rest of [" \u0301 hello", " \u17D2 hello", " \u094D hello"]) {
    const fixture = await promptSetup("please ru", 60, () => rest)
    expect(fixture.ghost.accept()).toBe(false)
    expect(fixture.editor.plainText).toBe("please ru")
  }
})

async function promptSetup(text: string, width = 60, completePrompt?: (draft: string) => string | undefined, top = 1) {
  const fixture = await phraseSetup(text, width, false, undefined, top)
  fixture.ghost.dispose()
  const counts: UsageCounts = {}
  const memory = new PromptMemory()
  memory.observe([1, 2].map((id) => ({ id: String(id), created: id, text: "please run the full suite again" })))
  const ghost = new ComposerGhost(fixture.editor, fixture.predictor, () => fixture.view, () => RGBA.fromHex("#888888"), fixture.renderer, false, undefined,
    () => ({ cycle: true, summon: "Ctrl+Y", accept: "Tab", dismiss: "Esc", colors: pickerColors }), (kind) => usageFor(counts, kind), false, completePrompt ?? ((draft) => memory.complete(draft)))
  cleanups.push(() => ghost.dispose())
  await fixture.renderOnce()
  return { ...fixture, ghost, counts }
}

test("full prompts paint after the draft, Tab inserts everything and one undo restores it", async () => {
  const fixture = await promptSetup("please ru")
  expect(fixture.captureCharFrame()).toContain("please run the full suite again")
  expect(fixture.editor.plainText).toBe("please ru")
  expect(fixture.ghost.acceptPhrase()).toBe(true)
  expect(fixture.editor.plainText).toBe("please run the full suite again")
  expect(fixture.counts).toEqual({ prompt: { shown: 1, accepted: 1, dismissed: 0, saved: "n the full suite again".length - 1 } })
  expect(fixture.editor.undo()).toBe(true)
  expect(fixture.editor.plainText).toBe("please ru")
})

test("Right takes one word of a full prompt and keeps offering the rest", async () => {
  const fixture = await promptSetup("please ru")
  expect(fixture.ghost.accept()).toBe(true)
  expect(fixture.editor.plainText).toBe("please run")
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).toContain("please run the full suite again")
  expect(fixture.ghost.accept()).toBe(true)
  expect(fixture.editor.plainText).toBe("please run the")
})

test("dismissing a full prompt declines it for the rest of the draft", async () => {
  const fixture = await promptSetup("please ru")
  expect(fixture.ghost.dismiss()).toBe(true)
  fixture.editor.insertText("n")
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).not.toContain("full suite")
  fixture.editor.setText("please r")
  fixture.editor.gotoBufferEnd()
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).toContain("please run the full suite again")
})

test("a full prompt and word candidates are separate choices in the picker", async () => {
  const fixture = await promptSetup("please ru", 60, undefined, 4)
  expect(fixture.captureCharFrame()).toContain("please run the full suite again")
  expect(fixture.ghost.canCycle()).toBe(true)
  expect(fixture.ghost.summon()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.ghost.pickerVisible()).toBe(true)
  const frame = fixture.captureCharFrame()
  expect(frame).toContain("› please run the full suite again")
  expect(frame).toMatch(/│ +run +│/)
  expect(fixture.ghost.cycle(1)).toBe(true)
  await fixture.renderOnce()
  expect(fixture.ghost.accept()).toBe(true)
  expect(fixture.editor.plainText).toBe("please run")
})

test("full prompts with no visible remainder are not offered", async () => {
  for (const rest of ["\u200b\u200b\u200b\u200b", "\u2800\u2800\u2800\u2800", " \uFE0F \uFE0F \uFE0F \uFE0F", "\u034F\u034F\u034F\u034F", "\u{E0100}\u{E0100}\u{E0100}\u{E0100}", "\u1160\u1160\u1160\u1160", " \uFE0F hello", "   \u094D", " \u0301 \u0301"]) {
    const fixture = await promptSetup("please zzz", 60, () => rest)
    expect(fixture.ghost.visible(), JSON.stringify(rest)).toBe(false)
    expect(fixture.ghost.acceptPhrase()).toBe(false)
  }
})

test("Escape closes a prompt picker before declining the prompt", async () => {
  const fixture = await promptSetup("please ru", 60, undefined, 4)
  expect(fixture.ghost.summon()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.ghost.pickerVisible()).toBe(true)
  expect(fixture.ghost.dismiss()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.ghost.pickerVisible()).toBe(false)
  expect(fixture.captureCharFrame()).toContain("please run the full suite again")
  expect(fixture.ghost.dismiss()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).not.toContain("full suite")
  fixture.editor.insertText("n")
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).not.toContain("full suite")
})

test("fast acceptance after cycling counts the newly selected candidate as shown", async () => {
  const fixture = await promptSetup("please ru", 60, undefined, 4)
  expect(fixture.ghost.summon()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.ghost.pickerVisible()).toBe(true)
  expect(fixture.ghost.cycle(1)).toBe(true)
  expect(fixture.ghost.accept()).toBe(true)
  expect(fixture.editor.plainText).toBe("please run")
  expect(fixture.counts.completion).toMatchObject({ shown: 1, accepted: 1 })
  expect(fixture.counts.prompt).toMatchObject({ shown: 1, accepted: 0 })
})

test("full prompts fall back to words when they do not fit or the draft is not plain prose", async () => {
  const narrow = await promptSetup("please ru", 20)
  expect(narrow.captureCharFrame()).toContain("please run")
  expect(narrow.captureCharFrame()).not.toContain("full")
  const marked = await promptSetup("please ru")
  marked.editor.extmarks.create({ start: 0, end: 6 })
  await marked.renderOnce()
  expect(marked.captureCharFrame()).not.toContain("full suite")
})

test("shrinking an open picker moves the selection off a full prompt that no longer fits", async () => {
  const fixture = await promptSetup("please ru", 60, undefined, 6)
  spyOn(fixture.predictor, "candidates").mockReturnValue([
    { word: "run", suffix: "n", confidence: 0.6 },
    { word: "rust", suffix: "st", confidence: 0.4 },
  ])
  fixture.ghost.invalidate()
  await fixture.renderOnce()
  expect(fixture.ghost.summon()).toBe(true)
  await fixture.renderOnce()
  expect(fixture.captureCharFrame()).toContain("› please run the full suite again")
  fixture.resize(24, 9)
  fixture.editor.parent!.width = 24
  await fixture.renderOnce()
  expect(fixture.ghost.pickerVisible()).toBe(true)
  expect(fixture.captureCharFrame()).toContain("› run")
  expect(fixture.captureCharFrame()).toContain("please run")
  expect(fixture.ghost.accept()).toBe(true)
  expect(fixture.editor.plainText).toBe("please run")
})
