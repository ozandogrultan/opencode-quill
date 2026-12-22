import { expect, test } from "bun:test"
import { PromptMemory } from "../src/prompts"
import { normalizeWord } from "../src/prose"

function memory(...texts: string[]) {
  const result = new PromptMemory()
  result.observe(texts.map((text, index) => ({ id: String(index), created: index, text })))
  return result
}

test("offers the rest of a prompt sent at least twice", () => {
  const prompts = memory("run the full test suite", "Run the full test suite.", "explain this function")
  expect(prompts.complete("ru")).toBeUndefined()
  expect(prompts.complete("run")).toBe(" the full test suite.")
  expect(prompts.complete("RUN the")).toBe(" full test suite.")
  expect(prompts.complete("exp")).toBeUndefined()
  expect(prompts.complete("run the full test sui")).toBeUndefined()
  expect(prompts.complete("other\nrun")).toBeUndefined()
})

test("abstains until one prompt clearly leads", () => {
  const prompts = memory("commit and push", "commit and push", "commit and release", "commit and release")
  expect(prompts.complete("commit")).toBeUndefined()
  expect(prompts.complete("commit and r")).toBe("elease")
  const mixed = memory("check the logs", "check the logs", "check the tests")
  expect(mixed.complete("check")).toBeUndefined()
  expect(mixed.complete("check the l")).toBeUndefined()
  expect(mixed.complete("check the ")).toBeUndefined()
})

test("never offers secrets, commands, multi-line or oversized prompts", () => {
  for (const text of ["use token abcdef please", "/quill stats now", "!git status --short", "git push origin main",
    "npm run build", "docker compose up", "cat private notes", "sudo cat private notes", "echo hello world",
    "first line\nsecond line", "long " + "word ".repeat(120)]) {
    expect(memory(text, text).complete(text.slice(0, 4))).toBeUndefined()
  }
})

test("skips code, paths, URLs, shell syntax, calls, invisible text and drafts inside masked prose", () => {
  for (const text of [
    "run `npm test` now", "check /Users/ozan/file now", "open https://user:pass@example.com", "use $HOME now",
    "console.log(hello) now", "call foo() now", "call foo(bar) now", "set {a} now", "please review\u200b\u200b\u200b\u200b",
    "review 3 files now", "review ٣ files now", "error = value now", "check README.md now", "open ./docs/file now",
    "open ../README now", "first line\u2028second line", "my API key is sunflower",
    "my private key is sunflower", "my access key is sunflower", "my signing key is sunflower",
    "my session cookie is sunflower", "my session cookie value is sunflower", "my passcode is sunflower",
    "my recovery phrase is sunflower", "my recovery codes are sunflower and daisy", "my ssh key is sunflower",
    "my backup codes are sunflower", "my session cookie contains sunflower",
    "my session cookies are sunflower and daisy", "my seed-phrase is sunflower and daisy",
    "my pass phrase is sunflower", "my pass-phrase is sunflower", "my recovery key is sunflower",
    "my pass word is sunflower", "my encryption key is sunflower",
    "my authentication code is sunflower", "my pin code is sunflower",
    "my OTP is sunflower", "my login code is sunflower", "my security code is sunflower",
    "my login-code is sunflower", "my security-code is sunflower", "my two-factor code is sunflower",
  ]) {
    expect(memory(text, text).complete(text.slice(0, 4)), text).toBeUndefined()
  }
  const marked = memory("please review the docs \uFE0F \uFE0F \uFE0F \uFE0F", "please review the docs \uFE0F \uFE0F \uFE0F \uFE0F")
  expect(marked.complete("please review the docs")).toBeUndefined()
  const prompts = memory("what do you recommend?", "what do you recommend?")
  expect(prompts.complete("what do")).toBe(" you recommend?")
  expect(prompts.complete("what do `x")).toBeUndefined()
  expect(prompts.complete("what do https://")).toBeUndefined()
  expect(prompts.complete("what do /Users/")).toBeUndefined()
})

test("forgotten words stay hidden from history that arrives later", () => {
  const prompts = new PromptMemory()
  prompts.forget("quill")
  prompts.observe([{ id: "a", created: 1, text: "please review Quill" }, { id: "b", created: 2, text: "please review Quill" }])
  expect(prompts.complete("please")).toBeUndefined()
  const late = new PromptMemory()
  late.observe([{ id: "a", created: 1, text: "please review Quill" }])
  late.forget("quill")
  late.observe([{ id: "b", created: 2, text: "please review Quill" }])
  expect(late.complete("please")).toBeUndefined()
})

test("matches ignored and forgotten words using canonical prose tokens", () => {
  const decomposed = "cafe\u0301"
  const prompts = memory(`please review ${decomposed} now`, `please review ${decomposed} now`)
  expect(prompts.complete("please review")).toBe(` ${decomposed} now`)
  expect(prompts.complete("please review", [normalizeWord("café")])).toBeUndefined()
  prompts.forget("café")
  expect(prompts.complete("please review")).toBeUndefined()
  const long = "é".repeat(17)
  const folded = "e\u0301".repeat(17)
  const longPrompts = memory(`please review ${folded} now`, `please review ${folded} now`)
  expect(longPrompts.complete("please review")).toBe(` ${folded} now`)
  expect(longPrompts.complete("please review", [normalizeWord(long)])).toBeUndefined()
  longPrompts.forget(long)
  expect(longPrompts.complete("please review")).toBeUndefined()
})

test("rejects combining-mark-only remainders", () => {
  for (const rest of ["   \u094D", " \u0301 \u0301"]) {
    const prompts = memory("please review" + rest, "please review" + rest)
    expect(prompts.complete("please review"), JSON.stringify(rest)).toBeUndefined()
  }
})

test("rejects stored prompts containing default-ignorable characters", () => {
  for (const mark of ["\u034F", "\u{E0100}", "\u1160", "\u2800", "\uFE0F"]) {
    const text = `please review ${mark} the docs`
    expect(memory(text, text).complete("please review"), JSON.stringify(mark)).toBeUndefined()
  }
})

test("counts each message once and honors ignored, forgotten and cleared prompts", () => {
  const prompts = new PromptMemory()
  const sent = { id: "a", created: 1, text: "please review Quill" }
  expect(prompts.observe([sent])).toBe(true)
  expect(prompts.observe([sent])).toBe(false)
  expect(prompts.complete("please")).toBeUndefined()
  prompts.observe([{ ...sent, id: "b" }])
  expect(prompts.complete("please")).toBe(" review Quill")
  expect(prompts.complete("please", ["quill"])).toBeUndefined()
  prompts.forget("quill")
  expect(prompts.observe([sent])).toBe(false)
  expect(prompts.complete("please")).toBeUndefined()
  prompts.clear()
  prompts.observe([sent, { ...sent, id: "b" }])
  expect(prompts.complete("please")).toBeUndefined()
})