import { blank, wordSequences, type Command, type Grammar, type Word } from "./prose"

const NAME = "-{0,2}[A-Za-z][A-Za-z0-9._+:-]*"
const PIECE = new RegExp(`^(?:-{1,2}|${NAME})$`)
const WORD = /-{0,2}[A-Za-z](?:[A-Za-z0-9._+:-]*[A-Za-z0-9])?/g
const WHOLE_WORD = /^-{0,2}[A-Za-z](?:[A-Za-z0-9._+:-]*[A-Za-z0-9])?$/
const OPERATORS = /[|;&<>()]+/
const SECRET_WORDS = /token|secret|passw|pass[\s_-]+word|pass[\s_-]*code|pass[\s_-]*phrase|\bpass:|(?:^|\s)--?pass(?:in|out)?\b|pwd=|bearer|authorization|credential|(?:api|access|private|signing|recovery|encryption)[-_]?\s*key|cookies?(?:\s+values?)?(?:\s*[:=]|\s+(?:is|was|are|were|contains?|has|have|includes?)\b)|\b(?:recovery|seed)[\s_-]+(?:phrases?|words?|codes?)\b|\bbackup[\s_-]+codes?\b|\bssh[\s_-]+keys?\b|\bmnemonic\b|\b(?:(?:authentication|verification|auth|one[\s_-]*time|two[\s_-]*factor|login|security)[\s_-]+codes?|otp)\b|\bpin(?:\s+codes?)?(?:\s*[:=]|\s+(?:is|was|are|were)\b)|--cookie|\b(?:curl|wget)\b.*cookie/i
const SECRET_COMMANDS = /\b(?:redis|valkey)-cli\b.*\s(?:auth|config\s+set\s+(?:requirepass|masterauth)|acl\s+setuser)\b|\brabbitmqctl\b.*\s(?:add_user|authenticate_user)\b/i
const SECRET_SHAPES = new RegExp([
  /\bsk[-_]|\bgh[pousr]_|\bgithub_pat_|\bglpat-|\bxox[abprs]-|\beyJ[\w-]{10,}|\bAKIA[0-9A-Z]{16}/.source,
  /\b(?:curl|wget|https?|xh)\b.*\s(?:-[A-Za-z]*[uU]\s*|--(?:proxy-)?user[\s=]+|-a\s*|--auth[\s=]+)\S*:/.source,
  /\b(?:mysql|mysqlsh|mysqldump|mysqladmin|mariadb)\b.*\s-[A-Za-z]*p\S/.source,
  /\b(?:sshpass|redis-cli|valkey-cli|mongo(?:sh)?)\b.*\s-[pa]|\b(?:un)?zip\b.*\s-[A-Za-z]*P/.source,
  /\bcurl\b.*\s(?:-[A-Za-z]*E\s*|--(?:proxy-)?cert[\s=]+)\S*:/.source,
  /\bcurl\b.*\s-b/.source,
  /\bopenssl\b.*\s-k\s|\bsudo\s+(?:-\S+\s+(?:[^-\s]\S*\s+)?)*(?:-[A-Za-z]*S|--stdin\b)|\s--(?:[\w-]+-)?key(?![\w-])/.source,
  /\bssh-keygen\b.*\s-[A-Za-z]*N\s*(?!''(?=$|[\s;&|)])|""(?=$|[\s;&|)]))\S|\bssh-keygen\b.*\s-[A-Za-z]*P|\b7z[a-z]*\b.*\s-p\S|\b(?:un)?rar\b.*\s-h?p\S|\bvault\s+login\b/.source,
].join("|"))

// Matched against the text as typed, since normalizing hides what quotes and expansions contain.
const TYPED_SECRETS = [
  /token|secret|passw|passphrase|\bpass:|\s-pass(?:in|out)?\b|pwd=|bearer|authorization|credential|(?:api|access|private)[-_]?key|cookie\s*[:=]|--cookie|\b(?:curl|wget)\b.*cookie/i,
  /\b(?:redis|valkey)-cli\b.*\s(?:auth|config\s+set\s+(?:requirepass|masterauth)|acl\s+setuser)\b|\brabbitmqctl\b.*\sadd_user\b/i,
  /\bsk[-_]|\bgh[pousr]_|\bgithub_pat_|\bglpat-|\bxox[abprs]-|\beyJ[\w-]{10,}|\bAKIA[0-9A-Z]{16}/,
  /\b(?:curl|wget|https?|xh)\b.*\s(?:-u\s*|--user[\s=]+)\S*:/,
  /\b(?:mysql|mysqldump|mysqladmin|mariadb)\b.*\s-p\S/,
  /\b(?:sshpass|redis-cli|valkey-cli|mongo(?:sh)?)\b.*\s-[pa]|\b(?:docker|podman)\s+login\b.*\s-p\b|\b(?:un)?zip\b.*\s-P\s/,
  /\bcurl\b.*\s-b/,
  /\bopenssl\b.*\s-k\s|\bsudo\s+(?:-\S+\s+(?:[^-\s]\S*\s+)?)*(?:-[A-Za-z]*S|--stdin\b)|\s--(?:[\w-]+-)?key(?![\w-])/,
  /\bssh-keygen\b.*\s-N\s*(?!''|"")\S|\b7z\b.*\s-p\S|\b(?:un)?rar\b.*\s-h?p\S|\bvault\s+login\b/,
]

function skipSingle(text: string, start: number): number {
  const end = text.indexOf("'", start + 1)
  return end === -1 ? text.length : end + 1
}

function skipAnsiQuote(text: string, start: number): number {
  for (let index = start + 2; index < text.length; index++) {
    if (text[index] === "\\") { index++; continue }
    if (text[index] === "'") return index + 1
  }
  return text.length
}

function skipBacktick(text: string, start: number): number {
  for (let index = start + 1; index < text.length; index++) {
    if (text[index] === "\\") { index++; continue }
    if (text[index] === "`") return index + 1
  }
  return text.length
}

function skipDouble(text: string, start: number): number {
  for (let index = start + 1; index < text.length; index++) {
    const char = text[index]
    if (char === "\\") { index++; continue }
    if (char === "\"") return index + 1
    if (char === "`") { index = skipBacktick(text, index) - 1; continue }
    if (char === "$" && text[index + 1] === "(") { index = skipBalanced(text, index + 2, "(", ")") - 1; continue }
    if (char === "$" && text[index + 1] === "{") { index = skipBalanced(text, index + 2, "{", "}") - 1; continue }
  }
  return text.length
}

function skipBalanced(text: string, start: number, open: string, close: string): number {
  let depth = 1
  for (let index = start; index < text.length; index++) {
    const char = text[index]
    if (char === "\\") { index++; continue }
    if (char === "'") { index = skipSingle(text, index) - 1; continue }
    if (char === "\"") { index = skipDouble(text, index) - 1; continue }
    if (char === "`") { index = skipBacktick(text, index) - 1; continue }
    if (char === "$" && text[index + 1] === "'") { index = skipAnsiQuote(text, index) - 1; continue }
    if (char === open) depth++
    else if (char === close) {
      depth--
      if (depth === 0) return index + 1
    }
  }
  return text.length
}

function quotedContent(text: string, start: number, end: number, close: string): string {
  const last = end > start + 1 && text[end - 1] === close ? end - 1 : end
  return text.slice(start + 1, last)
}

function decodeAnsi(text: string): string {
  return text.replace(/\\(?:x([0-9A-Fa-f]{1,2})|u([0-9A-Fa-f]{1,4})|U([0-9A-Fa-f]{1,8})|([0-7]{1,3})|([\s\S]))/g,
    (_match, hex: string | undefined, short: string | undefined, long: string | undefined, octal: string | undefined, escaped: string | undefined) => {
      const code = hex ? parseInt(hex, 16) : short ? parseInt(short, 16) : long ? parseInt(long, 16) : octal ? parseInt(octal, 8) : undefined
      if (code !== undefined) return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "\u0000"
      switch (escaped) {
        case "n": return "\u0000"
        case "t": return "\u0000"
        case "r": return "\u0000"
        case "a": return "\u0000"
        case "b": return "\u0000"
        case "e": case "E": return "\u0000"
        case "f": return "\u0000"
        case "v": return "\u0000"
        default: return escaped ?? ""
      }
    })
}

function normalizeShell(text: string): string {
  const source = text.replace(/\\[ \t]*\r?\n/g, "")
  let normalized = ""
  for (let index = 0; index < source.length;) {
    const char = source[index]
    if (/\s/.test(char)) { normalized += " "; index++; continue }
    if (OPERATORS.test(char)) {
      const match = /^[|;&<>()]+/.exec(source.slice(index))!
      normalized += ` ${match[0]} `
      index += match[0].length
      continue
    }
    let word = ""
    let empty = ""
    while (index < source.length) {
      const current = source[index]
      if (/\s/.test(current) || OPERATORS.test(current)) break
      if (current === "\\") {
        const next = source[index + 1]
        if (next === undefined) { index++; break }
        word += /\s/.test(next) ? "\u0000" : next
        index += 2
      } else if (current === "$" && source[index + 1] === "'") {
        const end = skipAnsiQuote(source, index)
        const body = decodeAnsi(quotedContent(source, index + 1, end, "'")).replace(/\s/g, "\u0000")
        if (body) word += body
        else if (!empty) empty = "''"
        index = end
      } else if (current === "'") {
        const end = skipSingle(source, index)
        const body = quotedContent(source, index, end, "'").replace(/\s/g, "\u0000")
        if (body) word += body
        else if (!empty) empty = "''"
        index = end
      } else if (current === "\"") {
        const end = skipDouble(source, index)
        const body = quotedContent(source, index, end, "\"").replace(/\\([\s\S])/g, (_match, escaped: string) => /\s/.test(escaped) ? "\u0000" : escaped).replace(/\s/g, "\u0000")
        if (body) word += body
        else if (!empty) empty = "\"\""
        index = end
      } else if (current === "`") {
        const end = skipBacktick(source, index)
        word += "\u0000".repeat(end - index)
        index = end
      } else if (current === "$" && source[index + 1] === "(") {
        const end = skipBalanced(source, index + 2, "(", ")")
        word += "\u0000".repeat(end - index)
        index = end
      } else if (current === "$" && source[index + 1] === "{") {
        const end = skipBalanced(source, index + 2, "{", "}")
        word += "\u0000".repeat(end - index)
        index = end
      } else {
        word += current
        index++
      }
    }
    normalized += (word || empty) + " "
  }
  return normalized
}

function maskInert(text: string): string {
  const hide = (value: string) => " ".repeat(value.length)
  let masked = ""
  for (let index = 0; index < text.length;) {
    const char = text[index]
    if (char === "\\") {
      const end = Math.min(index + 2, text.length)
      masked += hide(text.slice(index, end))
      index = end
    } else if (char === "$" && text[index + 1] === "'") {
      const end = skipAnsiQuote(text, index)
      masked += hide(text.slice(index, end))
      index = end
    } else if (char === "'") {
      const end = skipSingle(text, index)
      masked += hide(text.slice(index, end))
      index = end
    } else if (char === "`") {
      const end = skipBacktick(text, index)
      masked += hide(text.slice(index, end))
      index = end
    } else if (char === "\"") {
      const end = skipDouble(text, index)
      masked += hide(text.slice(index, end))
      index = end
    } else if (char === "$" && text[index + 1] === "(") {
      const end = skipBalanced(text, index + 2, "(", ")")
      masked += hide(text.slice(index, end))
      index = end
    } else if (char === "$" && text[index + 1] === "{") {
      const end = skipBalanced(text, index + 2, "{", "}")
      masked += hide(text.slice(index, end))
      index = end
    } else if (char === "$") {
      const match = /^\$[\w@#?*!$-]*/.exec(text.slice(index))
      const end = index + (match?.[0].length ?? 1)
      masked += hide(text.slice(index, end))
      index = end
    } else {
      masked += char
      index++
    }
  }
  return masked
}

function plausible(piece: string): boolean {
  return !piece || (PIECE.test(piece) && !(piece.length >= 16 && /\d/.test(piece)))
}

function hasLoginPassword(text: string): boolean {
  return text.split("\n").some((line) => {
    const client = line.search(/\b(?:docker|podman)\b/)
    if (client === -1) return false
    const login = line.slice(client).search(/\slogin\b/)
    return login !== -1 && /\s-p/.test(line.slice(client + login + 1))
  })
}

function matchesSecret(text: string): boolean {
  return SECRET_WORDS.test(text) || SECRET_COMMANDS.test(text) || SECRET_SHAPES.test(text) || hasLoginPassword(text)
}

export function maskShell(text: string): string {
  if (TYPED_SECRETS.some((pattern) => pattern.test(text)) || matchesSecret(normalizeShell(text))) return blank(text)
  let masked = ""
  for (let index = 0; index < text.length;) {
    const char = text[index]
    if (/\s/.test(char)) { masked += char; index++; continue }
    if (OPERATORS.test(char)) {
      const match = /^[|;&<>()]+/.exec(text.slice(index))!
      masked += match[0]
      index += match[0].length
      continue
    }
    const start = index
    let plain = true
    while (index < text.length) {
      const current = text[index]
      if (/\s/.test(current) || OPERATORS.test(current)) break
      if (current === "\\") { plain = false; index = Math.min(index + 2, text.length); continue }
      if (current === "$" && text[index + 1] === "'") { plain = false; index = skipAnsiQuote(text, index); continue }
      if (current === "'") { plain = false; index = skipSingle(text, index); continue }
      if (current === "\"") { plain = false; index = skipDouble(text, index); continue }
      if (current === "`") { plain = false; index = skipBacktick(text, index); continue }
      if (current === "$" && text[index + 1] === "(") { plain = false; index = skipBalanced(text, index + 2, "(", ")"); continue }
      if (current === "$" && text[index + 1] === "{") { plain = false; index = skipBalanced(text, index + 2, "{", "}"); continue }
      if (current === "$") {
        plain = false
        const match = /^\$[\w@#?*!$-]*/.exec(text.slice(index))
        index += match?.[0].length ?? 1
        continue
      }
      index++
    }
    const word = text.slice(start, index)
    masked += plain && plausible(word) ? word : blank(word)
  }
  return masked
}

export function hasSecret(text: string): boolean {
  const normalized = text.replace(/\\[ \t]*\r?\n/g, "").replace(/\\[ \t]/g, "\u0000")
    .replace(/\r?\n/g, " ").replace(/(["'])([^"'\s]+)\1/g, "$2")
  return matchesSecret(normalized)
}

export function shellWords(text: string, masked = maskShell(text)): Word[] {
  return [...masked.matchAll(WORD)]
    .filter((match) => WHOLE_WORD.test(match[0]) && match[0].length <= 32 && !/[._+:-]/.test(masked[match.index + match[0].length] ?? ""))
    .map((match) => ({ text: match[0], start: match.index, end: match.index + match[0].length }))
}

export function shellCommands(text: string, words: readonly Word[]): Command[] {
  const bare = maskInert(text).replace(/[<>]+&[\w-]*|&>+/g, blank)
  const commands: Command[] = []
  let start = 0
  for (const end of [...[...bare.matchAll(/[|;&()\n]/g)].map(({ index }) => index), bare.length]) {
    const inside = words.filter((word) => word.start >= start && word.start < end && bare[word.start] !== " ")
    const assigned = words.length ? [...bare.slice(start, end).matchAll(/(?<!\S)(?:--[A-Za-z][\w-]*|-[A-Za-z])(?==)/g)].map(([flag]) => flag) : []
    commands.push({
      words: inside,
      flags: [...inside.map((word) => word.text).filter((word) => word.startsWith("-")), ...assigned.filter((flag) => plausible(flag) && shellGrammar.isWord(flag))],
    })
    start = end + 1
  }
  return commands
}

export const shellGrammar: Grammar = {
  prose: false,
  normalize: (word) => word,
  isWord: (word) => WHOLE_WORD.test(word) && word.length <= 32,
  isPrefix: (prefix) => PIECE.test(prefix) && prefix.length <= 32,
  mask: maskShell,
  words: shellWords,
  sequences: (text, masked) => wordSequences(text, shellWords(text, masked)),
  commands: shellCommands,
  wordEnd: new RegExp(`(?:-{1,2}|${NAME})$`),
  boundary: /[ \t\n|;&(]/,
}