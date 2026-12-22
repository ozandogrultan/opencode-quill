import { leftContext, proseGrammar, proseWords, type CompletionQuery, type Grammar } from "./prose"

export type Frequency = { word: string; count: number }
export type Snapshot = {
  version: 1
  words: [string, number][]
  bigrams: [string, number][]
  trigrams: [string, number][]
  forms?: [string, number][]
  repeats?: [string, number][]
  seen: string[]
  clearedAt?: number
}
export type Prompt = { id: string; text: string }
export type Prediction = { suffix: string; word: string; confidence: number; replace?: number }

const DISCOUNT = 0.5
const CONFIDENCE = 0.3
const SHORT_CONFIDENCE = 0.4
const NEXT_SUPPORT = 5
const NEXT_SURE = 0.5
const EXACT_RATIO = 0.7
const FRAGMENT_RATIO = 3
const MIN_TYPO_SCORE = 0.000001
const REPAIR_LENGTH = 7
const REPAIR_FLOOR = 0.000003
const REPAIR_SHARE = 0.8
const LONG_WORD = new RegExp(`^[a-z]{${REPAIR_LENGTH},}$`)
const INFLECTIONS = ["s", "es", "d", "ed", "er", "ers", "ing"]
const TECHNICAL_WORDS = [
  "memoize", "memoized", "refactor", "refactored", "refactoring", "refactors", "throughput",
]
const PRIOR_LIMIT = 20_000
const WORD_LIMIT = 8000
const CONTEXT_LIMIT = 30_000
const DECAY_TOTAL = 100_000
const ANCHOR_WEIGHT = 0.9
const COMMAND_WRAPPERS = new Set(["sudo", "doas", "nice", "watch", "time", "env", "nohup", "command", "exec", "xargs", "if", "then", "elif", "else", "while", "until", "do"])

export function emptySnapshot(): Snapshot {
  return { version: 1, words: [], bigrams: [], trigrams: [], forms: [], seen: [] }
}

function sentenceStart(text: string, start: number): boolean {
  let index = start - 1
  while (index >= 0 && /[ \t"“‘(\[*>#-]/.test(text[index])) index--
  return index < 0 || /[\n.!?:]/.test(text[index])
}

function restore(rows: [string, number][], limit: number, grammar: Grammar, parts = 1, forms = false): Map<string, number> {
  return new Map(rows.slice(0, limit).filter(([key, count]) => {
    if (typeof key !== "string" || key.length > parts * 64 + parts - 1 || !Number.isFinite(count) || count <= 0) return false
    const words = key.split("\0")
    return words.length === parts && words.every((word) => grammar.isWord(word) && (forms
      ? word === word.normalize("NFC").replaceAll("’", "'")
      : word === grammar.normalize(word)))
  }))
}

export function forgetWord(snapshot: Snapshot, word: string): Snapshot {
  const target = proseGrammar.normalize(word)
  const keep = ([key]: [string, number]) => !key.split("\0").includes(target)
  const copy = (rows: [string, number][]): [string, number][] => rows.map(([key, count]) => [key, count])
  return {
    ...snapshot,
    words: copy(snapshot.words.filter(keep)),
    bigrams: copy(snapshot.bigrams.filter(keep)),
    trigrams: copy(snapshot.trigrams.filter(keep)),
    ...(snapshot.forms ? { forms: copy(snapshot.forms.filter(([form]) => proseGrammar.normalize(form) !== target)) } : {}),
    seen: [...snapshot.seen],
  }
}

const byCount = (a: [string, number], b: [string, number]) => b[1] - a[1]

export function trim(map: Map<string, number>, limit: number): [string, number][] {
  if (map.size <= limit) return [...map].sort(byCount)
  return [...map].reverse().sort(byCount).slice(0, limit).reverse().sort(byCount)
}

function increment(map: Map<string, number>, word: string): void {
  const count = map.get(word) ?? 0
  map.delete(word)
  map.set(word, count + 1)
}

export class PersonalModel {
  readonly words: Map<string, number>
  readonly bigrams: Map<string, number>
  readonly trigrams: Map<string, number>
  readonly forms: Map<string, number>
  readonly repeats: Map<string, number>
  readonly seen: Set<string>
  readonly clearedAt: number | undefined

  constructor(snapshot: Snapshot = emptySnapshot(), private readonly grammar: Grammar = proseGrammar) {
    this.clearedAt = Number.isFinite(snapshot.clearedAt) ? snapshot.clearedAt : undefined
    this.words = restore(snapshot.words, WORD_LIMIT, grammar)
    this.bigrams = restore(snapshot.bigrams, CONTEXT_LIMIT, grammar, 2)
    this.trigrams = restore(snapshot.trigrams, CONTEXT_LIMIT, grammar, 3)
    this.forms = restore(snapshot.forms ?? [], WORD_LIMIT, grammar, 1, true)
    this.repeats = restore(snapshot.repeats ?? [], WORD_LIMIT, grammar)
    this.seen = new Set(snapshot.seen)
  }

  observe(prompts: readonly Prompt[]): boolean {
    let changed = false
    for (const prompt of prompts) {
      if (this.seen.has(prompt.id)) continue
      this.seen.add(prompt.id)
      changed = true
      if (prompt.text.length > 4000 || prompt.text.split("\n").length > 12) continue
      const masked = this.grammar.mask(prompt.text)
      if (this.grammar.commands) {
        const repeated = this.grammar.commands(prompt.text, this.grammar.words(prompt.text, masked))
          .flatMap(({ flags }) => flags.filter((flag, index) => flags.indexOf(flag) !== index))
        for (const flag of new Set(repeated)) increment(this.repeats, flag)
      }
      for (const sequence of this.grammar.sequences(prompt.text, masked)) {
        const words = sequence.map((word) => word.text)
        for (let index = 0; index < words.length; index++) {
          const { start, end } = sequence[index]
          increment(this.words, words[index])
          const form = prompt.text.slice(start, end).normalize("NFC").replaceAll("’", "'")
          if (this.grammar.prose && form !== words[index] && !sentenceStart(masked, start)) increment(this.forms, form)
          if (index > 0) increment(this.bigrams, `${words[index - 1]}\0${words[index]}`)
          if (index > 1) increment(this.trigrams, `${words[index - 2]}\0${words[index - 1]}\0${words[index]}`)
        }
      }
    }
    let total = 0
    for (const count of this.words.values()) total += count
    if (total > DECAY_TOTAL) {
      for (const map of [this.words, this.bigrams, this.trigrams, this.forms, this.repeats]) {
        for (const [key, count] of map) {
          if (count > 1) map.set(key, Math.floor(count / 2))
          else map.delete(key)
        }
      }
    }
    return changed
  }

  snapshot(): Snapshot {
    return {
      version: 1,
      words: trim(this.words, WORD_LIMIT),
      bigrams: trim(this.bigrams, CONTEXT_LIMIT),
      trigrams: trim(this.trigrams, CONTEXT_LIMIT),
      forms: trim(this.forms, WORD_LIMIT),
      ...(this.repeats.size ? { repeats: trim(this.repeats, WORD_LIMIT) } : {}),
      seen: [...this.seen],
      ...(this.clearedAt === undefined ? {} : { clearedAt: this.clearedAt }),
    }
  }
}

type Totals = { total: number; types: number; max: number }

function totals(counts: Map<string, number>): Map<string, Totals> {
  const result = new Map<string, Totals>()
  for (const [key, count] of counts) {
    const context = key.slice(0, key.lastIndexOf("\0"))
    const entry = result.get(context) ?? { total: 0, types: 0, max: 0 }
    entry.total += count
    entry.types++
    entry.max = Math.max(entry.max, count)
    result.set(context, entry)
  }
  return result
}

function lowerBound(words: readonly string[], prefix: string): number {
  let low = 0
  let high = words.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (words[middle] < prefix) low = middle + 1
    else high = middle
  }
  return low
}

function editKind(source: string, target: string, targetLength = target.length): "transpose" | "insert" | "delete" | "substitute" | undefined {
  const sourceLength = source.length
  if (Math.abs(sourceLength - targetLength) > 1) return
  let i = 0
  while (i < sourceLength && i < targetLength && source.charCodeAt(i) === target.charCodeAt(i)) i++
  if (i === sourceLength && i === targetLength) return
  if (sourceLength === targetLength) {
    if (i + 1 < sourceLength && source.charCodeAt(i) === target.charCodeAt(i + 1) && source.charCodeAt(i + 1) === target.charCodeAt(i)) {
      for (let j = i + 2; j < sourceLength; j++) if (source.charCodeAt(j) !== target.charCodeAt(j)) return
      return "transpose"
    }
    for (let j = i + 1; j < sourceLength; j++) if (source.charCodeAt(j) !== target.charCodeAt(j)) return
    return "substitute"
  }
  if (sourceLength < targetLength) {
    for (let j = i; j < sourceLength; j++) if (source.charCodeAt(j) !== target.charCodeAt(j + 1)) return
    return "insert"
  }
  for (let j = i; j < targetLength; j++) if (source.charCodeAt(j + 1) !== target.charCodeAt(j)) return
  const doubled = (i > 0 && source.charCodeAt(i) === source.charCodeAt(i - 1)) || (i + 1 < sourceLength && source.charCodeAt(i) === source.charCodeAt(i + 1))
  return doubled ? "delete" : undefined
}

const KEY_ROWS = ["qwertyuiop", "asdfghjkl", "zxcvbnm"]
const KEY_POSITIONS = new Map<string, [number, number]>(KEY_ROWS.flatMap((row, y) => [...row].map((key, x): [string, [number, number]] => [key, [x + y * 0.5, y]])))
const ADJACENT_BOOST = 1.25

function adjacentKeys(a: string, b: string): boolean {
  const first = KEY_POSITIONS.get(a)
  const second = KEY_POSITIONS.get(b)
  if (!first || !second || a === b) return false
  return Math.abs(first[1] - second[1]) <= 1 && Math.abs(first[0] - second[0]) <= 1
}

function adjacentSubstitution(source: string, target: string, length: number): boolean {
  let index = 0
  while (index < length && source[index] === target[index]) index++
  return index < length && adjacentKeys(source[index], target[index])
}

function typoWeight(prefix: string, word: string, wholeWord = false, protectEnding = false, keyboard = false): number {
  const prefixChars = [...prefix]
  const prefixLength = prefixChars.length
  const wordChars = [...word]
  const wordLength = wordChars.length
  if (prefixLength < 3) return 0
  const sameHead = prefixChars[0] === wordChars[0]
  const swappedHead = prefixLength >= 5 && prefixChars[0] === wordChars[1] && prefixChars[1] === wordChars[0]
  if (!sameHead && !swappedHead) return 0
  const full = editKind(prefix, word)
  if (wholeWord && !full) return 0
  if (full === "transpose") return 0.25
  if (full && !sameHead) return 0
  if (full && prefixLength < 5 && !word.includes("'")) return 0
  if (full === "insert" || full === "delete") return 0.06
  if (full === "substitute") return keyboard && adjacentSubstitution(prefix, word, prefix.length) ? 0.04 * ADJACENT_BOOST : 0.04
  if (prefixLength < 5 || wordLength <= prefixLength) return 0
  const partial = editKind(prefix, word, prefix.length)
  if (partial === "transpose") return 0.06
  if (!sameHead) return 0
  if (partial === "substitute" && !(protectEnding && word.startsWith(prefixChars.slice(0, -1).join("")))) {
    return keyboard && adjacentSubstitution(prefix, word, prefix.length) ? 0.02 * ADJACENT_BOOST : 0.02
  }
  if (wordLength > prefixLength + 1 && editKind(prefix, word, prefix.length + 1) === "insert") return 0.03
  if (editKind(prefix, word, prefix.length - 1) === "delete") return 0.02
  return 0
}

function typoConfidence(score: number, total: number, summoned = false): number | undefined {
  if (score < MIN_TYPO_SCORE || (!summoned && score / (total || 1) < 0.45)) return
  return score
}

function applyCase(source: string, word: string): string {
  if (source.length > 1 && source === source.toUpperCase()) return word.toUpperCase()
  const first = source[0]
  if (first && first === first.toUpperCase() && first !== first.toLowerCase()) {
    return word[0].toUpperCase() + word.slice(1)
  }
  return word === "i" || word.startsWith("i'") ? `I${word.slice(1)}` : word
}

function sameRows(map: Map<string, number>, rows: [string, number][]): boolean {
  if (map.size !== rows.length) return false
  let i = 0
  for (const [key, count] of map) {
    if (rows[i][0] !== key || rows[i][1] !== count) return false
    i++
  }
  return true
}

export class WordPredictor {
  private revision = 0

  get modelRevision(): number { return this.revision }

  readonly prior = new Map<string, number>()
  private priorTotal = 0
  private personal = new PersonalModel()
  private personalTotal = 0
  private bigramTotals = new Map<string, Totals>()
  private trigramTotals = new Map<string, Totals>()
  private vocabulary: string[] = []
  private known = new Set<string>()
  private followers = new Map<string, string[]>()
  private forms = new Map<string, string>()
  private manual = new Map<string, string>()
  private ignored = new Set<string>()
  private manualBase = 0
  private readonly correctTypos: boolean
  private readonly correctCasing: boolean
  private readonly keyboardAware: boolean
  private readonly commandAwareShell: boolean
  private boosts: ReadonlyMap<string, number> = new Map()
  private repeatedFlags = new Set<string>()

  constructor(
    prior: readonly Frequency[],
    readonly grammar: Grammar = proseGrammar,
    private readonly minSuggestedWordLength = 0,
    options: { correctTypos?: boolean; correctCasing?: boolean; keyboardAware?: boolean; commandAwareShell?: boolean } = {},
  ) {
    this.correctTypos = options.correctTypos !== false
    this.correctCasing = options.correctCasing !== false
    this.keyboardAware = options.keyboardAware === true
    this.commandAwareShell = options.commandAwareShell === true
    for (const { word, count } of prior) {
      const key = grammar.normalize(word)
      if (!grammar.isWord(key) || !Number.isFinite(count) || count <= 0) continue
      this.prior.set(key, (this.prior.get(key) ?? 0) + count)
      this.priorTotal += count
      if (this.prior.size >= PRIOR_LIMIT) break
    }
    this.setPersonal(emptySnapshot())
  }

  setPersonal(snapshot: Snapshot): boolean {
    if (this.revision && sameRows(this.personal.words, snapshot.words) &&
      sameRows(this.personal.bigrams, snapshot.bigrams) && sameRows(this.personal.trigrams, snapshot.trigrams) &&
      sameRows(this.personal.forms, snapshot.forms ?? []) && sameRows(this.personal.repeats, snapshot.repeats ?? [])) return false
    this.revision++
    this.personal = new PersonalModel({ ...snapshot, seen: [] }, this.grammar)
    this.personalTotal = [...this.personal.words.values()].reduce((sum, count) => sum + count, 0)
    this.bigramTotals = totals(this.personal.bigrams)
    this.trigramTotals = totals(this.personal.trigrams)
    this.index()
    return true
  }

  setBoosts(boosts: ReadonlyMap<string, number>): boolean {
    if (!this.grammar.prose) return false
    const next = new Map<string, number>()
    for (const [word, value] of boosts) {
      const key = this.grammar.normalize(word)
      if (!this.grammar.isWord(key) || !Number.isFinite(value) || value <= 1) continue
      next.set(key, Math.min(2, Math.max(next.get(key) ?? 1, value)))
    }
    if (this.boosts.size === next.size && [...next].every(([word, value]) => this.boosts.get(word) === value)) return false
    this.revision++
    this.boosts = next
    return true
  }

  setVocabulary(dictionary: readonly string[], ignored: readonly string[]): boolean {
    if (!this.grammar.prose) return false
    const skip = new Set<string>()
    for (const entry of ignored) {
      const key = this.grammar.normalize(entry.trim())
      if (this.grammar.isWord(key)) skip.add(key)
    }
    const manual = new Map<string, string>()
    for (const entry of dictionary) {
      const form = entry.trim().normalize("NFC").replaceAll("’", "'")
      const key = this.grammar.normalize(form)
      if (this.grammar.isWord(key) && !skip.has(key) && !manual.has(key)) manual.set(key, form)
    }
    const before = [...this.manual]
    const same = skip.size === this.ignored.size && [...skip].every((word) => this.ignored.has(word)) &&
      manual.size === before.length && [...manual].every(([word, form], index) => before[index][0] === word && before[index][1] === form)
    if (same) return false
    this.revision++
    this.ignored = skip
    this.manual = manual
    this.index()
    return true
  }

  private index(): void {
    const counts = this.personal.words
    const learned = [...counts].filter(([, count]) => count >= 2).map(([word]) => word).sort()
    const fragments = new Set<string>()
    for (let index = 0; index < learned.length; index++) {
      const word = learned[index]
      if (this.prior.has(word)) continue
      for (let next = index + 1; next < learned.length && learned[next].startsWith(word); next++) {
        if (!"/-.".includes(learned[next][word.length]) && counts.get(learned[next])! >= (this.grammar.prose ? FRAGMENT_RATIO : 1) * counts.get(word)!) {
          fragments.add(word)
          break
        }
      }
    }
    this.vocabulary = [...new Set([...this.prior.keys(), ...learned.filter((word) => !fragments.has(word)), ...this.manual.keys()])]
      .filter((word) => !this.ignored.has(word)).sort()
    this.known = new Set(this.vocabulary)
    this.manualBase = this.manual.size ? 1 / (this.prior.size || this.manual.size) : 0
    this.repeatedFlags = new Set()
    if (!this.grammar.prose) {
      for (const [key, count] of this.personal.bigrams) {
        if (count >= 2) {
          const [first, second] = key.split("\0")
          if (first === second) this.repeatedFlags.add(first)
        }
      }
      for (const [key, count] of this.personal.trigrams) {
        if (count >= 2) {
          const [first, , last] = key.split("\0")
          if (first === last) this.repeatedFlags.add(first)
        }
      }
    }
    this.followers = new Map()
    for (const map of [this.personal.bigrams, this.personal.trigrams]) {
      for (const [key, count] of map) {
        if (count < 2) continue
        const split = key.lastIndexOf("\0")
        const context = key.slice(0, split)
        const list = this.followers.get(context) ?? []
        list.push(key.slice(split + 1))
        this.followers.set(context, list)
      }
    }
    const forms = new Map<string, [string, number]>()
    for (const [form, count] of this.personal.forms) {
      const word = this.grammar.normalize(form)
      if ((forms.get(word)?.[1] ?? 0) < count) forms.set(word, [form, count])
    }
    this.forms = new Map([...forms].filter(([word, [, count]]) => count * 2 > (counts.get(word) ?? 0)).map(([word, [form]]) => [word, form]))
    for (const [word, form] of this.manual) this.forms.set(word, form)
  }

  private *nearbyWords(prefix: string, wholeWord = false): IterableIterator<string> {
    const chars = [...prefix]
    const heads = [chars[0]]
    if (chars.length >= 5 && chars[0] !== chars[1]) heads.push(chars[1] + chars[0])
    const maxLength = wholeWord || chars.length < 5 ? chars.length + 1 : Infinity
    for (const head of heads) {
      for (let index = lowerBound(this.vocabulary, head); index < this.vocabulary.length; index++) {
        const word = this.vocabulary[index]
        if (!word.startsWith(head)) break
        if (word.includes("/")) continue
        if (word.length < chars.length - 1) continue
        const length = [...word].length
        if (length >= chars.length - 1 && length <= maxLength) yield word
      }
    }
  }

  private repairLongWord(query: CompletionQuery, prefix: string, context: readonly string[], local: ReadonlyMap<string, number>): Prediction | undefined {
    if (TECHNICAL_WORDS.some((word) => word.startsWith(prefix))) return
    if (INFLECTIONS.some((ending) => prefix.endsWith(ending) && this.known.has(prefix.slice(0, -ending.length)))) return
    const heads = prefix[0] === prefix[1] ? [prefix[0]] : [prefix[0], prefix[1] + prefix[0]]
    let best = ""
    let bestBase = 0
    let bestScore = 0
    let sum = 0
    for (const head of heads) {
      for (let index = lowerBound(this.vocabulary, head); index < this.vocabulary.length; index++) {
        const word = this.vocabulary[index]
        if (!word.startsWith(head)) break
        if (word.length < REPAIR_LENGTH || word.includes("/")) continue
        const kind = editKind(prefix, word)
        if (prefix[0] !== word[0]) {
          if (kind !== "transpose") continue
        } else if (!kind && editKind(word, prefix) !== "insert") continue
        const base = this.score(word, context, true) + 0.003 * Math.min(local.get(word) ?? 0, 3)
        const score = base * 0.04
        sum += score
        if (score <= bestScore) continue
        best = word
        bestBase = base
        bestScore = score
      }
    }
    if (bestBase < REPAIR_FLOOR || bestScore / sum < REPAIR_SHARE || best.length < this.minSuggestedWordLength) return
    if (best.startsWith(prefix.slice(0, -2))) return
    const form = this.correctCasing ? this.forms.get(best) ?? best : this.manual.get(best) ?? best
    return { suffix: applyCase(query.prefix, form), word: best, confidence: bestScore, replace: query.prefix.length }
  }

  private score(word: string, context: readonly string[], typo = false): number {
    const prior = (this.prior.get(word) ?? 0) / (this.priorTotal || 1)
    const personal = (this.personal.words.get(word) ?? 0) / (this.personalTotal || 1)
    const ratio = this.personalTotal / (this.personalTotal + 100)
    const weight = this.priorTotal ? (typo ? Math.min(0.7, ratio) : ratio) : 1
    let score = weight * personal + (1 - weight) * prior
    if (this.manualBase && this.manual.has(word)) score = Math.max(score, this.manualBase)
    const previous = context.at(-1)
    const bigram = previous && this.bigramTotals.get(previous)
    if (bigram) {
      const count = this.personal.bigrams.get(`${previous}\0${word}`) ?? 0
      score = Math.max(count - DISCOUNT, 0) / bigram.total + DISCOUNT * bigram.types / bigram.total * score
    }
    const pair = context.length === 2 ? context.join("\0") : undefined
    const trigram = pair && this.trigramTotals.get(pair)
    if (trigram && trigram.total >= 2) {
      const count = this.personal.trigrams.get(`${pair}\0${word}`) ?? 0
      const discounted = Math.max(count - DISCOUNT, 0) / trigram.total + DISCOUNT * trigram.types / trigram.total * score
      score = trigram.max >= 2 ? discounted : Math.max(score, discounted)
    }
    return score
  }

  private resolveContext(raw: readonly string[], local: ReadonlyMap<string, number>): string[] {
    if (!this.grammar.prose || !this.correctTypos) return [...raw]
    const resolved: string[] = []
    for (const word of raw) {
      if (this.manual.has(word) || this.prior.has(word) || (this.personal.words.get(word) ?? 0) >= 2 || (local.get(word) ?? 0) >= 2 || word.length < 3) {
        resolved.push(word)
        continue
      }
      let best = word
      let bestScore = 0
      let sum = 0
      for (const candidate of this.nearbyWords(word, true)) {
        if ((this.bigramTotals.get(candidate)?.total ?? 0) < 2) continue
        const weight = typoWeight(word, candidate, true, false, this.keyboardAware)
        if (!weight) continue
        const score = this.score(candidate, resolved, true) * weight
        sum += score
        if (score > bestScore) {
          best = candidate
          bestScore = score
        }
      }
      resolved.push(typoConfidence(bestScore, sum) === undefined ? word : best)
    }
    return resolved
  }

  private shellContext(query: CompletionQuery) {
    if (!this.commandAwareShell || !query.words) return
    const command = this.grammar.commands?.(query.before, query.words).at(-1)
    if (!command) return
    const first = command.words.findIndex(({ text }) => !COMMAND_WRAPPERS.has(text))
    if (first < 0) return
    const [name, second] = command.words.slice(first)
    if (first && name.text.startsWith("-")) return
    const blankBetween = (start: number, end?: number) => !query.before.slice(start, end).replaceAll("\\\n", "").trim()
    const paired = second && !second.text.startsWith("-") && blankBetween(name.end, second.start)
    const context = paired ? [name.text, second.text] : [name.text]
    const direct = blankBetween((paired ? second : name).end)
    if (!paired && direct) return
    const key = context.join("\0")
    const counts = paired ? this.personal.trigrams : this.personal.bigrams
    const totals = paired ? this.trigramTotals : this.bigramTotals
    return { key, context, counts, total: totals.get(key)?.total ?? 0, used: new Set(command.flags), direct }
  }

  private repeatableFlag(word: string): boolean {
    return this.repeatedFlags.has(word) || (this.personal.repeats.get(word) ?? 0) >= 2
  }

  support(previous: string | undefined, word: string): number {
    return previous ? this.personal.bigrams.get(`${previous}\0${word}`) ?? 0 : 0
  }

  candidates(query: CompletionQuery, limit = 5, summoned = false, allowContractionReplacement = true): Prediction[] {
    const maximum = Number.isFinite(limit) ? Math.max(0, Math.min(5, Math.floor(limit))) : 5
    if (!maximum) return []
    const prefix = this.grammar.normalize(query.prefix)
    const prefixLength = [...prefix].length
    const words = query.words ?? (this.grammar.prose ? proseWords(query.before) : [])
    const local = new Map<string, number>()
    for (const word of words) if (!this.ignored.has(word.text)) increment(local, word.text)
    const rawContext = leftContext(query.before, words)
    const context = this.resolveContext(rawContext, local)
    const previous = context.at(-1)
    const pair = context.length === 2 ? context.join("\0") : undefined
    const shell = this.shellContext(query)
    const anchor = shell && shell.total >= 2 ? shell : undefined
    const flagsOnly = !!shell && !shell.direct
    const anchorEvidence = anchor && (query.next || prefix.startsWith("-")) ? anchor.total : 0
    const evidence = Math.max(this.bigramTotals.get(previous ?? "")?.total ?? 0, anchorEvidence)
    if (query.next && evidence < 2) return []
    if (!query.next && prefixLength < 2 && evidence < 2) return []
    const typedPrevious = rawContext.at(-1)
    let contraction: Prediction | undefined
    if (allowContractionReplacement && this.correctTypos && this.grammar.prose && !query.next && prefixLength >= 3 && typedPrevious && /^[a-z]+$/.test(prefix)) {
      const ending = /n(t)$|(d|ll|re|ve)$/.exec(prefix)
      if (ending && prefixLength + 1 >= this.minSuggestedWordLength) {
        const apostrophe = prefix.length - (ending[1] ?? ending[2]).length
        const word = `${prefix.slice(0, apostrophe)}'${prefix.slice(apostrophe)}`
        const count = this.ignored.has(word) ? 0 : this.personal.bigrams.get(`${typedPrevious}\0${word}`) ?? 0
        const total = this.bigramTotals.get(typedPrevious)?.total ?? 0
        if (count >= 2 && count > total / 2) {
          contraction = { word, suffix: applyCase(query.prefix, this.forms.get(word) ?? word), confidence: count / total, replace: query.prefix.length }
        }
      }
    }
    const lead = (list: Prediction[]) => contraction ? [contraction, ...list.filter(({ word }) => word !== contraction.word)].slice(0, maximum) : list
    const slash = prefix.includes("/")
    const anchored = (word: string) => !!anchor && (anchor.direct || word.startsWith("-"))
    const followed = (word: string) => (anchored(word) ? anchor!.counts.get(`${anchor!.key}\0${word}`) ?? 0 : 0) >= 2 || (previous ? this.personal.bigrams.get(`${previous}\0${word}`) ?? 0 : 0) >= 2 ||
      (pair ? this.personal.trigrams.get(`${pair}\0${word}`) ?? 0 : 0) >= 2
    const eligible = (word: string) => !query.next || followed(word)
    const candidates = new Map<string, number>()
    if (query.next) {
      const next = new Set([...this.followers.get(previous ?? "") ?? [], ...(pair && this.followers.get(pair)) || []])
      if (anchor) for (const word of this.followers.get(anchor.key) ?? []) if (anchored(word)) next.add(word)
      for (const word of [...next].sort()) if (this.known.has(word) && word.startsWith(prefix)) candidates.set(word, 1)
    } else {
      for (let index = lowerBound(this.vocabulary, prefix); index < this.vocabulary.length; index++) {
        const word = this.vocabulary[index]
        if (!word.startsWith(prefix)) break
        if (slash === word.includes("/")) candidates.set(word, 1)
      }
    }
    for (const word of local.keys()) if (!word.includes("/") && word.startsWith(prefix) && (query.next || !slash) && eligible(word)) candidates.set(word, 1)
    const suggest = (typos = false): Prediction[] => {
      type Ranked = { word: string; score: number; weight: number; raw: number }
      const byScore = (a: Ranked, b: Ranked) => b.score - a.score || (a.word < b.word ? -1 : 1)
      const ranked: Ranked[] = []
      const boosted: Ranked[] = []
      const retained = typos ? Math.max(2, maximum) : maximum
      const capacity = retained + (this.grammar.prose && candidates.has(prefix) && !query.next ? 1 : 0)
      let sum = 0
      for (const [word, weight] of candidates) {
        if (flagsOnly && !word.startsWith("-")) continue
        if (shell && word.startsWith("-") && shell.used.has(word) && word !== prefix && !this.repeatableFlag(word)) continue
        let base = this.score(word, context, weight < 1) + (query.next ? 0 : 0.003 * Math.min(local.get(word) ?? 0, 3))
        if (anchor && anchored(word) && (anchor.counts.get(`${anchor.key}\0${word}`) ?? 0) >= 2) base = Math.max(base, this.score(word, anchor.context) * ANCHOR_WEIGHT)
        const score = base * weight
        sum += score
        if (this.minSuggestedWordLength && word !== prefix && [...word].length < this.minSuggestedWordLength) continue
        const raw = Number(score.toPrecision(12))
        if (this.boosts.size && weight === 1 && !query.next && this.known.has(word) && this.boosts.has(word)) {
          boosted.push({ word, score: Number((raw * this.boosts.get(word)!).toPrecision(12)), weight, raw })
        }
        const last = ranked.at(-1)
        if (ranked.length === capacity && last && score < last.score * (1 - 1e-11)) continue
        ranked.push({ word, score: raw, weight, raw })
        ranked.sort(byScore)
        if (ranked.length > capacity) ranked.pop()
      }
      const exact = query.next ? 0 : ranked.find(({ word }) => word === prefix)?.raw ?? 0
      const short = prefixLength < 2
      const cautiousPrefix = short || (prefixLength === 2 && evidence < 2)
      const threshold = this.grammar.prose && cautiousPrefix ? SHORT_CONFIDENCE : CONFIDENCE
      const passes = (raw: number) => raw / (sum || 1) >= threshold && (!this.grammar.prose || raw >= EXACT_RATIO * exact)
      for (const entry of boosted) {
        if (!passes(entry.raw)) continue
        const index = ranked.findIndex(({ word }) => word === entry.word)
        if (index < 0) ranked.push(entry)
        else ranked[index] = entry
      }
      if (boosted.length) ranked.sort(byScore).splice(capacity)
      const [best, runnerUp] = ranked
      if (typos && !summoned && best && runnerUp && best.weight < 1 && best.score === runnerUp.score) return []
      const predictions: Prediction[] = []
      for (const { word: best, raw: bestScore, weight: bestWeight } of ranked) {
        if (best === prefix && !query.next) {
          if (!this.grammar.prose && !predictions.length) return []
          continue
        }
        const confidence = bestWeight < 1 ? typoConfidence(bestScore, sum, summoned) : query.next ? bestScore : bestScore / (sum || 1)
        const gate = query.next
          ? bestScore >= CONFIDENCE && (!this.grammar.prose || bestScore >= NEXT_SURE || this.support(previous, best) >= NEXT_SUPPORT)
          : passes(bestScore)
        if (!bestScore || confidence === undefined || (bestWeight === 1 && !gate && !summoned)) {
          if (!predictions.length) return []
          continue
        }
        const form = this.correctCasing ? this.forms.get(best) ?? best : this.manual.get(best) ?? best
        const shouting = this.grammar.prose && query.prefix.length > 1 && query.prefix === query.prefix.toUpperCase()
        const rewrite = this.correctCasing && !query.next && best.startsWith("i'") && query.prefix[0] === "i"
        const caseOnly = this.correctCasing && !query.next && !shouting && form !== best && !form.startsWith(query.prefix)
        if (bestWeight < 1 || rewrite || (!query.next && (caseOnly || form.length !== best.length))) {
          predictions.push({ suffix: applyCase(query.prefix, form), word: best, confidence, replace: query.prefix.length })
        } else if (query.next) {
          predictions.push({ suffix: this.grammar.prose ? applyCase("", form) : form, word: best, confidence })
        } else {
          const suffix = form.slice(prefix.length)
          predictions.push({ suffix: shouting ? suffix.toUpperCase() : suffix, word: best, confidence })
        }
      }
      return predictions.slice(0, maximum)
    }
    const completion = suggest()
    if (completion.length || query.next || prefixLength < 3 || slash || prefix.endsWith("'") || candidates.has(prefix) || !this.grammar.prose || !this.correctTypos) return lead(completion)
    const completable = candidates.size > 0
    const protectEnding = this.known.has([...prefix].slice(0, -1).join(""))
    for (const word of this.nearbyWords(prefix)) {
      if (candidates.has(word)) continue
      const weight = typoWeight(prefix, word, false, protectEnding, this.keyboardAware)
      if (weight > 0) candidates.set(word, weight)
    }
    for (const word of local.keys()) {
      if (candidates.has(word) || word.includes("/")) continue
      const weight = typoWeight(prefix, word, false, protectEnding, this.keyboardAware)
      if (weight > 0) candidates.set(word, weight)
    }
    const corrected = suggest(true)
    if (corrected.length || completable || !LONG_WORD.test(prefix)) return lead(corrected)
    const repair = this.repairLongWord(query, prefix, context, local)
    return lead(repair ? [repair] : [])
  }
}
