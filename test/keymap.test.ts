import { expect, test } from "bun:test"
import { completionLayer, displayShortcut } from "../src/keymap"
import { parseQuillCommand, resolveOptions } from "../src/options"

test("custom keys replace defaults and are passed to the host keymap", () => {
  const options = resolveOptions({ acceptKeys: ["ctrl+y", "<leader>a"], dismissKeys: ["ctrl+g"] })
  const layer = completionLayer(options, () => undefined)
  expect(layer.mode).toBe("base")
  expect(layer.commands?.filter((command) => command.id).map((command) => command.bind)).toEqual(["ctrl+y,<leader>a", "ctrl+g", undefined, undefined, undefined])
})

test("empty key lists disable default bindings but leave alternatives configurable by the host", () => {
  const layer = completionLayer(resolveOptions({ acceptKeys: [], dismissKeys: [], cycleNextKeys: [], cyclePreviousKeys: [] }), () => undefined)
  expect(layer.commands?.filter((command) => command.id).map((command) => command.bind)).toEqual([false, false, undefined, undefined, undefined])
})

test("commands fall through without an eligible suggestion", () => {
  let visible = false
  let eligible = false
  const suggestion = { visible: () => visible, accept: () => eligible, dismiss: () => eligible, canCycle: () => visible, cycle: () => eligible, summon: () => eligible, pickerVisible: () => false }
  const layer = completionLayer(resolveOptions({}), () => suggestion)
  for (const command of layer.commands!.filter((command) => command.id && command.id !== "quill.summon")) {
    expect((command.enabled as () => boolean)()).toBe(false)
    expect(command.run()).toBe(false)
    visible = true
    expect((command.enabled as () => boolean)()).toBe(true)
    expect(command.run()).toBe(false)
    eligible = true
    expect(command.run()).toBeUndefined()
    visible = false
    eligible = false
  }
})

test("option parsing preserves host syntax and rejects invalid input", () => {
  expect(resolveOptions({})).toEqual({ enabled: true, completeAtLineEnd: false, completeShell: true, completePhrases: false, completePrompts: false, keyboardAware: false, commandAwareShell: false, boostRecent: false, boostProject: false, correctCasing: true, correctTypos: true, dictionary: [], minSuggestedWordLength: 0, acceptKeys: ["tab", "right"], dismissKeys: ["escape"], cycleNextKeys: [], cyclePreviousKeys: [], summonKeys: [], warnings: [] })
  expect(resolveOptions({ completeAtLineEnd: true }).completeAtLineEnd).toBe(true)
  expect(resolveOptions({ acceptKeys: [" ctrl+y ", "ctrl+y"] }).acceptKeys).toEqual(["ctrl+y"])
  for (const input of [{ enabled: "yes" }, { completeAtLineEnd: "yes" }, { completeAtLineEnd: 1 }, { acceptKeys: false }, { acceptKeys: [""] }, { dismissKeys: [1] }, { cycleNextKeys: "tab" }, { cyclePreviousKeys: [null] }]) {
    expect(() => resolveOptions(input)).toThrow()
  }
})

test("duplicate and comma keys are dropped with a warning", () => {
  expect(resolveOptions({ acceptKeys: ["tab"], summonKeys: ["Tab"] })).toMatchObject({ acceptKeys: ["tab"], summonKeys: [], warnings: ["Tab in summonKeys ignored: already bound in acceptKeys"] })
  expect(resolveOptions({ cycleNextKeys: ["alt+n"], cyclePreviousKeys: ["alt+n"] })).toMatchObject({ cycleNextKeys: ["alt+n"], cyclePreviousKeys: [], warnings: ["alt+n in cyclePreviousKeys ignored: already bound in cycleNextKeys"] })
  expect(resolveOptions({ acceptKeys: ["ctrl+,", "ctrl+y"], summonKeys: [","] })).toMatchObject({ acceptKeys: ["ctrl+y"], summonKeys: [], warnings: ["ctrl+, in acceptKeys ignored: keys must not contain commas", ", in summonKeys ignored: keys must not contain commas"] })
})

test("a configured key takes over a default key from another action silently", () => {
  expect(resolveOptions({ dismissKeys: ["right"] })).toMatchObject({ acceptKeys: ["tab"], dismissKeys: ["right"], warnings: [] })
  expect(resolveOptions({ summonKeys: ["tab"] })).toMatchObject({ acceptKeys: ["right"], summonKeys: ["tab"], warnings: [] })
})

test("an action whose default keys are all taken by other actions is named in a warning", () => {
  const taken = resolveOptions({ dismissKeys: ["tab", "right"] })
  expect(taken.acceptKeys).toEqual([])
  expect(taken.warnings).toEqual(["acceptKeys left without keys: its defaults (tab, right) are bound to other actions"])
  expect(resolveOptions({ acceptKeys: [] }).warnings).toEqual([])
  expect(resolveOptions({ acceptKeys: ["ctrl+y"], dismissKeys: ["tab"] }).warnings).toEqual([])
})

test("keys are deduplicated case-insensitively within a list", () => {
  expect(resolveOptions({ acceptKeys: ["Tab", "tab", "ctrl+y"] })).toMatchObject({ acceptKeys: ["Tab", "ctrl+y"], warnings: [] })
})

test("valid configurations produce no warnings", () => {
  expect(resolveOptions({ acceptKeys: ["tab"], dismissKeys: ["escape"], summonKeys: ["ctrl+y"], cycleNextKeys: ["alt+n"], cyclePreviousKeys: ["alt+p"] })).toMatchObject({ summonKeys: ["ctrl+y"], warnings: [] })
})

test("minimum word length accepts non-negative integers and rejects invalid values", () => {
  for (const minSuggestedWordLength of [0, 5]) {
    expect(resolveOptions({ minSuggestedWordLength }).minSuggestedWordLength).toBe(minSuggestedWordLength)
  }
  for (const minSuggestedWordLength of [-1, 1.5, NaN, Infinity, "5", null, true]) {
    expect(() => resolveOptions({ minSuggestedWordLength })).toThrow("Quill minSuggestedWordLength must be a non-negative integer")
  }
})

test("custom cycle keys preserve direction", () => {
  const directions: number[] = []
  const suggestion = { visible: () => true, accept: () => true, dismiss: () => true, canCycle: () => true, cycle: (direction: 1 | -1) => { directions.push(direction); return true }, summon: () => false, pickerVisible: () => false }
  const layer = completionLayer(resolveOptions({ cycleNextKeys: ["alt+n"], cyclePreviousKeys: ["alt+p"] }), () => suggestion)
  for (const [id, binding] of [["quill.next", "alt+n"], ["quill.previous", "alt+p"]]) {
    const command = layer.commands!.find((command) => command.id === id)!
    expect(command.bind).toBe(binding)
    expect(command.palette).toBeUndefined()
    expect(command.run()).toBeUndefined()
  }
  expect(directions).toEqual([1, -1])
})

test("summon is opt-in and falls through when it cannot show a suggestion", () => {
  let available = false
  const suggestion = { visible: () => false, accept: () => false, dismiss: () => false, canCycle: () => false, cycle: () => false, summon: () => available, pickerVisible: () => false }
  const layer = completionLayer(resolveOptions({ summonKeys: ["ctrl+space"] }), () => suggestion)
  const summon = layer.commands!.find((command) => command.id === "quill.summon")!
  expect(summon.bind).toBe("ctrl+space")
  expect(summon.run()).toBe(false)
  available = true
  expect(summon.run()).toBeUndefined()
})

test("arrows only run when the picker is painted, even without plugin key options, and never bind Enter", () => {
  let picker = false
  const directions: number[] = []
  const suggestion = { visible: () => true, accept: () => true, dismiss: () => true, canCycle: () => true, cycle: (direction: 1 | -1) => { directions.push(direction); return true }, summon: () => true, pickerVisible: () => picker }
  const commands = completionLayer(resolveOptions({}), () => suggestion).commands!
  const arrows = commands.filter((command) => !command.id)
  expect(arrows.map((command) => command.bind)).toEqual(["down", "up"])
  expect(commands.some((command) => command.bind === "enter" || command.bind === "return")).toBe(false)
  for (const arrow of arrows) {
    expect((arrow.enabled as () => boolean)()).toBe(false)
    expect(arrow.run()).toBe(false)
  }
  picker = true
  for (const arrow of arrows) {
    expect((arrow.enabled as () => boolean)()).toBe(true)
    expect(arrow.run()).toBeUndefined()
  }
  expect(directions).toEqual([1, -1])
})

test("parses quill slash commands into toggle, explicit enable, and clear", () => {
  expect(parseQuillCommand(undefined)).toEqual({ type: "toggle" })
  expect(parseQuillCommand("")).toEqual({ type: "toggle" })
  expect(parseQuillCommand("toggle")).toEqual({ type: "toggle" })
  expect(parseQuillCommand("on")).toEqual({ type: "enable", value: true })
  expect(parseQuillCommand("off")).toEqual({ type: "enable", value: false })
  expect(parseQuillCommand("clear")).toEqual({ type: "clear" })
  expect(parseQuillCommand("reset")).toEqual({ type: "clear" })
  expect(parseQuillCommand("clear casing")).toEqual({ type: "casing" })
  expect(parseQuillCommand("RESET CASING")).toEqual({ type: "casing" })
  expect(parseQuillCommand("unknown")).toEqual({ type: "invalid" })
})

test("command ids stay stable and are not rebound by OpenCode keybinds", () => {
  const layer = completionLayer(resolveOptions({ summonKeys: ["ctrl+y"] }), () => undefined)
  expect(layer.commands!.filter((command) => command.id).map((command) => command.id)).toEqual(["quill.accept", "quill.dismiss", "quill.next", "quill.previous", "quill.summon"])
})

test("hints show the first displayable shortcut and skip control characters", () => {
  expect(displayShortcut(["\u001b", " ", "\u007f", " Tab "])).toBe("Tab")
  expect(displayShortcut(["⌃Y", "Tab"])).toBe("⌃Y")
  expect(displayShortcut(["\t", "\u009b"])).toBeUndefined()
  expect(displayShortcut([])).toBeUndefined()
})

test("keys bound to the picker arrows are dropped with a warning", () => {
  expect(resolveOptions({ summonKeys: ["Up", "ctrl+y"], cycleNextKeys: ["down"] })).toMatchObject({
    summonKeys: ["ctrl+y"],
    cycleNextKeys: [],
    warnings: ["down in cycleNextKeys ignored: already bound to the picker", "Up in summonKeys ignored: already bound to the picker"],
  })
})

test("correction and dictionary options default on and validate", () => {
  expect(resolveOptions({})).toMatchObject({ correctCasing: true, correctTypos: true, dictionary: [] })
  expect(resolveOptions({ correctCasing: false, correctTypos: false })).toMatchObject({ correctCasing: false, correctTypos: false })
  for (const input of [{ correctCasing: "no" }, { correctTypos: 0 }, { correctCasing: null }]) expect(() => resolveOptions(input)).toThrow()
})

test("dictionary words keep casing, normalize and deduplicate case-insensitively", () => {
  expect(resolveOptions({ dictionary: ["Kubernetes", "kubernetes", "don’t", "DON'T", "cafe\u0301", "café", "OpenCode"] }).dictionary).toEqual(["Kubernetes", "don't", "caf\u00e9", "OpenCode"])
  for (const dictionary of ["word", [1], [""], ["two words"], ["a/b"], ["/etc"], ["~/x"], ["a\\b"], ["x".repeat(33)], ["1234"]]) expect(() => resolveOptions({ dictionary })).toThrow()
})

test("parses private, shell clear, stats and word commands preserving argument case", () => {
  expect(parseQuillCommand("private on")).toEqual({ type: "private", value: true })
  expect(parseQuillCommand("PRIVATE Off")).toEqual({ type: "private", value: false })
  expect(parseQuillCommand("private")).toEqual({ type: "invalid" })
  expect(parseQuillCommand("clear shell")).toEqual({ type: "clearShell" })
  expect(parseQuillCommand("Reset SHELL")).toEqual({ type: "clearShell" })
  expect(parseQuillCommand("stats")).toEqual({ type: "stats" })
  expect(parseQuillCommand("stats now")).toEqual({ type: "invalid" })
  expect(parseQuillCommand("add Kubernetes")).toEqual({ type: "add", word: "Kubernetes" })
  expect(parseQuillCommand("ADD  OpenCode ")).toEqual({ type: "add", word: "OpenCode" })
  expect(parseQuillCommand("forget Foo")).toEqual({ type: "forget", word: "Foo" })
  expect(parseQuillCommand("Ignore Bar")).toEqual({ type: "ignore", word: "Bar" })
  expect(parseQuillCommand("unignore Bar")).toEqual({ type: "unignore", word: "Bar" })
  expect(parseQuillCommand("add don’t")).toEqual({ type: "add", word: "don't" })
  for (const input of ["add", "add two words", "add a/b", "add /etc", "add 123", "forget", "ignore x/y", "unignore"]) expect(parseQuillCommand(input)).toEqual({ type: "invalid" })
})

test.each(["completePhrases", "completePrompts", "keyboardAware", "boostProject", "boostRecent", "commandAwareShell"] as const)("validates %s as an opt-in boolean", (option) => {
  expect(resolveOptions({})[option]).toBe(false)
  expect(resolveOptions({ [option]: true })[option]).toBe(true)
  expect(() => resolveOptions({ [option]: 1 })).toThrow(option)
})

test("warns when keyboardAware is enabled while correctTypos is disabled", () => {
  expect(resolveOptions({ keyboardAware: true, correctTypos: false }).warnings).toEqual(["keyboardAware has no effect while correctTypos is false"])
  expect(resolveOptions({ keyboardAware: true, correctTypos: true }).warnings).toEqual([])
})

test("phrase mode moves Tab to whole-phrase acceptance and keeps other keys on single-word acceptance", () => {
  const calls: string[] = []
  const suggestion = { visible: () => true, accept: () => { calls.push("word"); return true }, acceptPhrase: () => { calls.push("phrase"); return true }, dismiss: () => true, canCycle: () => false, cycle: () => false, summon: () => false, pickerVisible: () => false }
  const commands = completionLayer(resolveOptions({ completePhrases: true }), () => suggestion).commands!
  expect(commands.filter((command) => command.id).map((command) => [command.id, command.bind])).toEqual([["quill.accept", "right"], ["quill.acceptPhrase", "tab"], ["quill.dismiss", "escape"], ["quill.next", undefined], ["quill.previous", undefined], ["quill.summon", undefined]])
  for (const id of ["quill.accept", "quill.acceptPhrase"]) expect(commands.find((command) => command.id === id)!.run()).toBeUndefined()
  expect(calls).toEqual(["word", "phrase"])
})

test("phrase mode without Tab in acceptKeys adds no phrase command, and the default layer is unchanged", () => {
  const custom = completionLayer(resolveOptions({ completePhrases: true, acceptKeys: ["ctrl+y"] }), () => undefined).commands!
  expect(custom.some((command) => command.id === "quill.acceptPhrase")).toBe(false)
  expect(custom.find((command) => command.id === "quill.accept")!.bind).toBe("ctrl+y")
  const tabOnly = completionLayer(resolveOptions({ completePhrases: true, acceptKeys: ["tab"] }), () => undefined).commands!
  expect(tabOnly.find((command) => command.id === "quill.accept")!.bind).toBe(false)
  expect(tabOnly.find((command) => command.id === "quill.acceptPhrase")!.bind).toBe("tab")
  const off = completionLayer(resolveOptions({}), () => undefined).commands!
  expect(off.some((command) => command.id === "quill.acceptPhrase")).toBe(false)
  expect(off.find((command) => command.id === "quill.accept")!.bind).toBe("tab,right")
})
