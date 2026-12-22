import { expect, test } from "bun:test"
import { mergeUsage, usageBreakdown, usageFor, usageSummary, usageTotal, type UsageCounts } from "../src/usage"

test("merging adds counts by kind without changing its sources", () => {
  const stored: UsageCounts = { typo: { shown: 4, accepted: 1, dismissed: 1, saved: 2 } }
  const fresh: UsageCounts = {}
  usageFor(fresh, "typo").shown++
  usageFor(fresh, "next").shown++
  const merged = mergeUsage(stored, fresh)
  expect(merged).toEqual({
    typo: { shown: 5, accepted: 1, dismissed: 1, saved: 2 },
    next: { shown: 1, accepted: 0, dismissed: 0, saved: 0 },
  })
  expect(stored.typo?.shown).toBe(4)
  expect(usageTotal(merged)).toEqual({ shown: 6, accepted: 1, dismissed: 1, saved: 2 })
  expect(usageBreakdown(merged)).toEqual([
    "Typo fixes: 5 shown, 1 accepted (20%), 1 dismissed, ~2 keys saved",
    "Next words: 1 shown, 0 accepted (0%), 0 dismissed, ~0 keys saved",
  ])
  expect(usageSummary(usageTotal({}))).toBe("0 shown, 0 accepted (0%), 0 dismissed, ~0 keys saved")
})
