const PART = "[\\p{L}\\p{M}]+(?:['’][\\p{L}\\p{M}]+)*"
const HYPHENATED = `${PART}(?:-${PART})*`
const EXTENSION = "(?:sh|md|json|jsonc|ts|tsx|js|jsx|mjs|cjs|yml|yaml|toml|lock|html|css|py|txt|rs|go|sql)"
const FILE = `${HYPHENATED}\\.${EXTENSION}`
const PREFIX = `(?:${FILE}|${HYPHENATED}(?:['’]|-?(?:\\/(?:${HYPHENATED}-?)?)?))`
const WORD = new RegExp(`(?:${FILE}(?![\\p{L}\\p{M}\\p{N}])|${HYPHENATED}(?:\\/${HYPHENATED})?)`, "gu")
const WHOLE_WORD = new RegExp(`^(?:${FILE}|${HYPHENATED}(?:\\/${HYPHENATED})?)$`, "u")
const WORD_PREFIX = new RegExp(`^${PREFIX}$`, "u")
const WORD_END = new RegExp(`${PREFIX}$`, "u")
const FILE_NAME = new RegExp(`^${FILE}$`, "u")
const BRAND = /^(?:\p{Lu}\p{Ll}+(?:\p{Lu}\p{Ll}+|\p{Lu}{2,})|\p{Ll}\p{Lu}\p{Ll}+|macOS|iOS|iPadOS|tvOS|watchOS|visionOS)$/u
const LIST_MARKER = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]/
const INDENTED = /^(?: {4}| {0,3}\t)/
const CODE_LINE = /^[ \t]*(?:[!$]|(?:const|let|var)\s+(?:[\w$]+\s*[=:;]|[{[])|function\s*\*?\s*[\w$]*\(|class\s+[\w$]+\s*(?:\{|extends\b)|import\s+type\s+(?:[{*]|[\w$]+\s*(?:,|from\b))|import\s*(?:[\w$]+\s*(?:,|from\b)|[{*("'])|import\s+[\w$]+(?:\.[\w$]+)+|import\s+[\w$.]+\s+as\s+[\w$]+\s*$|from\s+[\w$.]+\s+import\b|export\s+(?:default|const|let|var|function|class|async|interface|enum)\b|export\s+type\s+(?:\{|[\w$]+\s*[=<])|export\s*[{*]|Traceback\b|Error:)/

export type Word = { text: string; start: number; end: number }
export type CompletionQuery = { before: string; prefix: string; next: boolean; words?: readonly Word[] }
export type Command = { words: Word[]; flags: string[] }
export type Grammar = {
  prose: boolean
  normalize(word: string): string
  isWord(word: string): boolean
  isPrefix(prefix: string): boolean
  mask(text: string): string
  words(text: string, masked?: string): Word[]
  sequences(text: string, masked?: string): Word[][]
  commands?(text: string, words: readonly Word[]): Command[]
  wordEnd: RegExp
  boundary: RegExp
}

export function normalizeWord(word: string): string {
  return word.normalize("NFC").replaceAll("’", "'").toLowerCase()
}

export function isWord(word: string): boolean {
  return WHOLE_WORD.test(word) && [...word].length <= 32
}

function isPrefix(prefix: string): boolean {
  return WORD_PREFIX.test(prefix) && [...prefix].length <= 32
}

const INVISIBLE = /[\s\p{C}\p{Zl}\p{Zp}\u00AD\u034F\u061C\u115F-\u1160\u17B4-\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\u2800\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF0-\uFFF8\u{E0000}-\u{E0FFF}]/u
const MARK = /\p{M}/u

export function hasVisibleText(text: string): boolean {
  for (const character of text) if (!MARK.test(character) && !INVISIBLE.test(character)) return true
  return false
}

export function hasHiddenText(text: string): boolean {
  for (const character of text) if (character !== " " && character !== "\t" && INVISIBLE.test(character)) return true
  return false
}

export function blank(text: string): string {
  return text.replace(/[^\n]/g, " ")
}

function brandOrPlain(segment: string): boolean {
  return !/[\p{Ll}][\p{Lu}]/u.test(segment) || BRAND.test(segment.replace(/['’]s$/, ""))
}

export function maskProse(text: string): string {
  let fence: string | undefined
  let masked = text.replace(/[^\n]+/g, (line) => {
    if (fence) {
      const closing = /^ {0,3}(`{3,}|~{3,})[ \t\r]*$/.exec(line)?.[1]
      if (closing && closing[0] === fence[0] && closing.length >= fence.length) fence = undefined
      return blank(line)
    }
    const opening = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (opening && (opening[1][0] !== "`" || !opening[2].includes("`"))) {
      fence = opening[1]
      return blank(line)
    }
    return line
  })
  masked = masked.replace(/(`+)[\s\S]*?(?:\1|$)/g, blank)
  masked = masked.replace(/(?:https?:\/\/|www\.)\S+|\[[^\]\n]*\]\([^\)\n]*\)|<[^>\n]+>/g, blank)
  const source = (line: string, offset: number) => text.slice(offset, offset + line.length)
  masked = masked.replace(/[^\n]+/g, (line, offset: number) => CODE_LINE.test(source(line, offset)) ? blank(line) : line)
  let list = false
  masked = masked.replace(/[^\n]+/g, (line, offset: number) => {
    if (!line.trim()) return line
    const original = source(line, offset)
    if (!INDENTED.test(original)) {
      list = LIST_MARKER.test(original)
      return line
    }
    return list ? line : blank(line)
  })
  masked = masked.replace(/\S+/g, (token) => {
    if (/^[A-Z]?[a-z]+$/.test(token)) return token
    const core = token.replace(/^["“‘([{]+|["”’),;:!?}\]]+$/g, "")
    const bare = core.endsWith(".") ? core.slice(0, -1) : core
    const named = FILE_NAME.test(bare)
    if (/[_@=\\<>]|\d/.test(core) || /^[.~]/.test(core) || !bare.split(/[-/]/).every(brandOrPlain)) return blank(token)
    if (core.includes("-") && !WORD_PREFIX.test(bare)) return blank(token)
    if (core.includes("/") && !(core.endsWith(".") ? WHOLE_WORD.test(bare) : WORD_PREFIX.test(core))) return blank(token)
    if (!named && /[^.]+\.[^.]+|\.\.|--/.test(core)) return blank(token)
    return token
  })
  return masked
}

export function proseWords(text: string, masked = maskProse(text)): Word[] {
  return [...masked.matchAll(WORD)]
    .filter((match) => isWord(match[0]) && !/[/-]/.test(masked[match.index + match[0].length] ?? ""))
    .map((match) => ({ text: normalizeWord(match[0]), start: match.index, end: match.index + match[0].length }))
}

export function wordSequences(text: string, words: readonly Word[]): Word[][] {
  const sequences: Word[][] = []
  let previous = -1
  for (const word of words) {
    if (previous < 0 || !/^[ \t]+$/.test(text.slice(previous, word.start))) sequences.push([])
    sequences.at(-1)!.push(word)
    previous = word.end
  }
  return sequences
}

export function proseSequences(text: string, masked?: string): Word[][] {
  return wordSequences(text, proseWords(text, masked))
}

export const proseGrammar: Grammar = {
  prose: true,
  normalize: normalizeWord,
  isWord,
  isPrefix,
  mask: maskProse,
  words: proseWords,
  sequences: proseSequences,
  wordEnd: WORD_END,
  boundary: /[ \t\n"“([{]/,
}

export function leftContext(before: string, words: readonly Word[] = proseWords(before)): string[] {
  const result: string[] = []
  let end = before.length
  for (let index = words.length - 1; index >= 0 && result.length < 2; index--) {
    const word = words[index]
    if (!/^[ \t]*$/.test(before.slice(word.end, end))) break
    result.unshift(word.text)
    end = word.start
  }
  return result
}

export type TextRange = readonly [start: number, end: number]

function blankRanges(text: string, ranges: readonly TextRange[]): string {
  let result = ""
  let cursor = 0
  for (const [start, end] of [...ranges].sort((a, b) => a[0] - b[0])) {
    const from = Math.max(start, cursor)
    if (end <= from) continue
    result += text.slice(cursor, from) + text.slice(from, end).replace(/[^\n]/g, "\0")
    cursor = end
  }
  return result + text.slice(cursor)
}

export function completionQuery(draft: string, characterOffset: number, protectedRanges: readonly TextRange[] = [], completeAtLineEnd = false, grammar: Grammar = proseGrammar): CompletionQuery | undefined {
  if (!draft.trim() || draft.length > 16_000 || characterOffset < 0 || characterOffset > draft.length ||
    (characterOffset !== draft.length && (!completeAtLineEnd || draft[characterOffset] !== "\n"))) return
  const masked = grammar.mask(protectedRanges.length ? blankRanges(draft, protectedRanges) : draft).slice(0, characterOffset)
  const text = draft.slice(0, characterOffset)
  const prefix = grammar.wordEnd.exec(text)?.[0]
  let end = text.length
  if (prefix) {
    const start = text.length - prefix.length
    if (masked.slice(start) !== prefix || !grammar.isPrefix(prefix)) return
    const preceding = text[start - 1]
    if (preceding && !grammar.boundary.test(preceding)) return
    end = start
  } else if (!/[ \t]$/.test(text)) return
  const start = Math.max(0, end - 2000)
  const before = text.slice(start, end)
  const words = grammar.words(before, masked.slice(start, end))
  if (!prefix && !leftContext(before, words).length) return
  return { before, prefix: prefix ?? "", next: !prefix, words }
}
