export type PerPrompt = { metrics: string[]; split?: string; online?: boolean; alternatives?: boolean; prose: number[][]; sessions?: number[] }

const REPORTED: [string, string, boolean][] = [
  ["keysSaved", "net keys saved, automatic", true],
  ["wrongShown", "wrong shown", false],
  ["prefixSaved", "chars saved, prefix", true],
  ["nextSaved", "chars saved, next-word", true],
  ["nextWrong", "next-word wrong", false],
  ["endWrong", "complete-word wrong", false],
  ["netSaved", "net saved, alternatives", true],
]

function generator(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function pairedBootstrap(differences: number[], resamples = 2000, seed = 1) {
  const random = generator(seed)
  const n = differences.length
  const totals: number[] = []
  for (let r = 0; r < resamples; r++) {
    let sum = 0
    for (let i = 0; i < n; i++) sum += differences[Math.floor(random() * n)]
    totals.push(sum)
  }
  totals.sort((a, b) => a - b)
  const total = differences.reduce((sum, value) => sum + value, 0)
  const low = totals[Math.floor(0.025 * (resamples - 1))]
  const high = totals[Math.ceil(0.975 * (resamples - 1))]
  return { total, low, high, excludesZero: low > 0 || high < 0 }
}

function byCluster(differences: number[], sessions: number[]): number[] {
  const sums = new Map<number, number>()
  differences.forEach((difference, i) => sums.set(sessions[i], (sums.get(sessions[i]) ?? 0) + difference))
  return [...sums.values()]
}

export function bootstrapReport(before: PerPrompt, after: PerPrompt, resamples = 2000, seed = 1): string {
  if (before.prose.length !== after.prose.length) throw new Error("per-prompt files cover different numbers of prompts")
  if (!before.prose.length) throw new Error("per-prompt files are empty")
  if (before.split !== after.split) throw new Error(`per-prompt files use different splits (${before.split} and ${after.split})`)
  if (before.online !== after.online) throw new Error("per-prompt files differ in --online replay")
  const words = [before.metrics.indexOf("words"), after.metrics.indexOf("words")]
  if (words[0] < 0 || words[1] < 0) throw new Error("per-prompt files lack the words column")
  if (before.prose.some((row, i) => row[words[0]] !== after.prose[i][words[1]])) throw new Error("per-prompt files cover different prompts (words per prompt differ)")
  if (!before.sessions !== !after.sessions) throw new Error("per-prompt files disagree on session indexes (rerun both with the same eval)")
  const clustered = !!before.sessions
  if (clustered && (before.sessions!.length !== before.prose.length || before.sessions!.some((session, i) => session !== after.sessions![i]))) {
    throw new Error("per-prompt files cover different sessions (session indexes differ)")
  }
  const comparable = !!(before.alternatives && after.alternatives)
  const unit = clustered ? `resampling ${new Set(before.sessions).size} sessions` : "resampling prompts (no session indexes)"
  const lines = [`paired bootstrap: ${before.prose.length} prompts, ${unit}, ${resamples} resamples, seed ${seed}; difference = after - before, summed over prompts`]
  for (const [key, label, higherIsBetter] of REPORTED) {
    const column = before.metrics.indexOf(key)
    const other = after.metrics.indexOf(key)
    if (key === "netSaved" && !comparable) continue
    if (column < 0 || other < 0) {
      lines.push(`  ${label} skipped: missing from ${column < 0 ? "before" : "after"} file`)
      continue
    }
    const differences = before.prose.map((row, i) => after.prose[i][other] - row[column])
    const { total, low, high, excludesZero } = pairedBootstrap(clustered ? byCluster(differences, before.sessions!) : differences, resamples, seed)
    const verdict = !excludesZero ? "CI includes 0" : (total > 0) === higherIsBetter ? "better, CI excludes 0" : "worse, CI excludes 0"
    lines.push(`  ${label.padEnd(26)}${String(total).padStart(7)}  95% CI [${low}, ${high}]  ${verdict}`)
  }
  if (!comparable) lines.push("  net saved, alternatives skipped: both files need --alternatives")
  return lines.join("\n")
}
