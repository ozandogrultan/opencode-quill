import { expect, test } from "bun:test"
import { VocabularyWindow } from "../src/boosts"

const prompt = (created: number, text: string, project = "a") => ({ id: String(created), created, text, project })

test("project vocabulary separates projects, counts distinct prompts and caps combined boosts", () => {
  const window = new VocabularyWindow()
  window.observe([prompt(1, "alpha alpha beta"), prompt(2, "alpha"), prompt(3, "gamma", "b")])
  const a = window.boosts(false, "a")
  expect(a.get("alpha")!).toBeGreaterThan(a.get("beta")!)
  expect(a.has("gamma")).toBe(false)
  expect([...window.boosts(false, "b").keys()]).toEqual(["gamma"])
  expect(window.boosts(false).size).toBe(0)
  expect(window.boosts(true, "a").get("alpha")!).toBeLessThanOrEqual(2)
})

test("recency follows creation time, never sync order, and expires old evidence", () => {
  const window = new VocabularyWindow()
  window.observe([prompt(30, "newest"), prompt(1, "oldest"), prompt(30, "duplicate")])
  window.observe(Array.from({ length: 20 }, (_, i) => prompt(i + 2, "middle")))
  expect(window.boosts(true).has("newest")).toBe(true)
  expect(window.boosts(true).has("oldest")).toBe(false)
  expect(window.boosts(true).has("duplicate")).toBe(false)
  window.observe(Array.from({ length: 80 }, (_, i) => prompt(i + 100, "later")))
  expect(window.boosts(false, "a").has("newest")).toBe(false)
})

test("boosts use only masked prose, skip large pastes and support forgetting and clearing", () => {
  const window = new VocabularyWindow()
  window.observe([prompt(1, "check `hidden` today"), prompt(2, "paste ".repeat(1000)), prompt(3, "more\n".repeat(13))])
  expect([...window.boosts(true).keys()].sort()).toEqual(["check", "today"])
  window.forget("check")
  expect(window.boosts(true).has("check")).toBe(false)
  window.clear()
  expect(window.boosts(true, "a").size).toBe(0)
})

test("rebuilding the window from retained history skips forgotten vocabulary", () => {
  const window = new VocabularyWindow()
  window.observe([prompt(1, "alpha forgotten")], [["alpha", 1]])
  expect([...window.boosts(true, "a").keys()]).toEqual(["alpha"])
})
