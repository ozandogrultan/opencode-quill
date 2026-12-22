export const USAGE_KINDS = ["completion", "typo", "next", "phrase", "prompt", "shell"] as const
export type UsageKind = typeof USAGE_KINDS[number]
export type Usage = { shown: number; accepted: number; dismissed: number; saved: number }
export type UsageCounts = Partial<Record<UsageKind, Usage>>

const LABELS: Record<UsageKind, string> = {
  completion: "Completions", typo: "Typo fixes", next: "Next words", phrase: "Phrases", prompt: "Full prompts", shell: "Shell",
}

export function emptyUsage(): Usage {
  return { shown: 0, accepted: 0, dismissed: 0, saved: 0 }
}

export function usageFor(counts: UsageCounts, kind: UsageKind): Usage {
  return counts[kind] ??= emptyUsage()
}

function addUsage(target: Usage, value: Usage): void {
  target.shown += value.shown
  target.accepted += value.accepted
  target.dismissed += value.dismissed
  target.saved += value.saved
}

export function mergeUsage(...sources: UsageCounts[]): UsageCounts {
  const result: UsageCounts = {}
  for (const source of sources) {
    for (const kind of USAGE_KINDS) {
      const value = source[kind]
      if (value) addUsage(usageFor(result, kind), value)
    }
  }
  return result
}

export function usageTotal(counts: UsageCounts): Usage {
  const total = emptyUsage()
  for (const kind of USAGE_KINDS) if (counts[kind]) addUsage(total, counts[kind])
  return total
}

export function usageSummary({ shown, accepted, dismissed, saved }: Usage): string {
  const rate = shown ? Math.round(100 * accepted / shown) : 0
  return `${shown} shown, ${accepted} accepted (${rate}%), ${dismissed} dismissed, ~${saved} keys saved`
}

export function usageBreakdown(counts: UsageCounts): string[] {
  return USAGE_KINDS.flatMap((kind) => {
    const value = counts[kind]
    return value ? [`${LABELS[kind]}: ${usageSummary(value)}`] : []
  })
}