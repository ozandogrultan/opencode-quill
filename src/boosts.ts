import { proseWords } from "./prose"

type Evidence = { id: string; created: number; project?: string; words: Set<string> }
type Prompt = { id: string; created?: number; project?: string; text: string }

export class VocabularyWindow {
  private entries: Evidence[] = []

  observe(prompts: readonly Prompt[], learned?: readonly [string, number][]): boolean {
    const entries = new Map<string, Evidence | Prompt>(this.entries.map((entry) => [entry.id, entry]))
    for (const prompt of prompts) {
      if (!Number.isFinite(prompt.created) || entries.has(prompt.id) || prompt.text.length > 4000 || prompt.text.split("\n").length > 12) continue
      entries.set(prompt.id, prompt)
    }
    if (entries.size === this.entries.length) return false
    const newest = [...entries.values()].sort((a, b) => b.created! - a.created! || a.id.localeCompare(b.id)).slice(0, 64)
    if (newest.every((entry, i) => entry === this.entries[i])) return false
    const known = learned && new Set(learned.map(([word]) => word))
    this.entries = newest.map((entry) => {
      if ("words" in entry) return entry
      const { id, created, project, text } = entry
      const words = new Set(proseWords(text).map((word) => word.text).filter((word) => !known || known.has(word)))
      return { id, created: created!, project, words }
    })
    return true
  }

  boosts(recent: boolean, project?: string): Map<string, number> {
    const result = new Map<string, number>()
    for (const [index, entry] of this.entries.entries()) {
      const weight = (recent && index < 16 ? (16 - index) / 64 : 0) + (project && entry.project === project ? 0.125 : 0)
      if (!weight) continue
      for (const word of entry.words) result.set(word, Math.min(2, (result.get(word) ?? 1) + weight))
    }
    return result
  }

  forget(word: string) {
    for (const entry of this.entries) entry.words.delete(word)
  }

  clear() {
    this.entries = []
  }
}
