import { completionQuery, hasHiddenText, hasVisibleText, maskProse, normalizeWord, proseWords } from "./prose"
import { hasSecret } from "./shell"

type Prompt = { id: string; created?: number; text: string }

const MEMORY_LIMIT = 2000
const MIN_TYPED = 3
const MIN_REMAINING = 4
const MAX_REMAINING = 120
const MIN_SENDS = 2
const MIN_SHARE = 0.8
const PROSE = /^[\p{L}\p{M} \t'’\-–—.,:!?"“”‘’…]+$/u
const TOKEN_EDGE = /^['’.,:!?"“”‘’…]+|['’.,:!?"“”‘’…]+$/gu
const TOKEN_WORD = /^[\p{L}\p{M}]+(?:['’\-–—][\p{L}\p{M}]+)*$/u

const COMMAND_WRAPPERS = new Set(["command", "env", "sudo", "time"])
const COMMANDS = new Set([
  "7z", "7zz", "apt", "apt-get", "aws", "az", "brew", "bun", "bunx", "cargo", "cat", "cd", "chmod", "chown", "cmake",
  "cp", "curl", "deno", "dnf", "docker", "echo", "find", "gh", "git", "go", "gpg", "gradle", "grep", "helm", "jq", "kubectl", "ls",
  "make", "mkdir", "mvn", "mv", "mysql", "mysqldump", "npx", "npm", "openssl", "pacman", "pip", "pip3", "pnpm",
  "podman", "poetry", "psql", "pwd", "redis-cli", "rg", "rm", "rmdir", "rsync", "rustc", "scp", "sed", "sqlite3",
  "ssh", "ssh-keygen", "sudo", "tar", "terraform", "touch", "unzip", "uv", "valkey-cli", "vault", "wget", "which",
  "whoami", "yarn", "yq", "yum", "zip",
])
const AMBIGUOUS = new Set(["cat", "cd", "cp", "echo", "find", "go", "ls", "make", "mkdir", "mv", "rm", "rmdir", "touch"])
const PROSE_AFTER_COMMAND = new Set([
  "a", "about", "an", "and", "are", "as", "at", "be", "but", "by", "for", "from", "her", "his", "in", "into", "is",
  "it", "its", "me", "my", "not", "of", "on", "or", "our", "the", "their", "them", "these", "this", "those", "to",
  "us", "was", "were", "with", "your",
])

function looksLikeCommand(text: string): boolean {
  const words = text.toLowerCase().split(/[ \t]+/)
    .map((word) => word.replace(/^[^\p{L}\p{N}-]+|[^\p{L}\p{N}-]+$/gu, ""))
    .filter(Boolean)
  let index = 0
  while (index < words.length && COMMAND_WRAPPERS.has(words[index])) index++
  const first = words[index]
  if (!first || !COMMANDS.has(first)) return false
  if (!AMBIGUOUS.has(first)) return true
  const second = words[index + 1]
  return !second || !PROSE_AFTER_COMMAND.has(second)
}

const promptKey = (text: string) => text.toLowerCase().replace(/[.!?]+$/, "")

function tokens(text: string): string[] {
  const normalized = text.normalize("NFC")
  return proseWords(normalized, normalized).map((word) => word.text)
}

function blocked(text: string, words: ReadonlySet<string>): boolean {
  if (!words.size) return false
  for (const word of tokens(text)) if (words.has(word)) return true
  return false
}

function proseOnly(text: string): boolean {
  if (!PROSE.test(text) || !hasVisibleText(text) || hasHiddenText(text)) return false
  for (const raw of text.split(/[ \t]+/)) if (raw) {
    const token = raw.replace(TOKEN_EDGE, "")
    if (token && !TOKEN_WORD.test(token)) return false
  }
  return true
}

function storable(text: string): boolean {
  return text.length >= MIN_TYPED + MIN_REMAINING && text.length <= 500 && proseOnly(text) &&
    !/^[/!@]/.test(text) && !looksLikeCommand(text) && !hasSecret(text) && maskProse(text) === text
}

export class PromptMemory {
  private entries = new Map<string, { created: number; text: string }>()
  private forgotten = new Set<string>()

  observe(prompts: readonly Prompt[]): boolean {
    let changed = false
    for (const { id, created, text } of prompts) {
      if (this.entries.has(id)) continue
      const trimmed = text.trim()
      this.entries.set(id, { created: created ?? 0, text: storable(trimmed) && !blocked(trimmed, this.forgotten) ? trimmed : "" })
      changed = true
    }
    if (!changed) return false
    this.entries = new Map([...this.entries].sort(([, a], [, b]) => b.created - a.created).slice(0, MEMORY_LIMIT))
    return true
  }

  complete(draft: string, ignored: readonly string[] = []): string | undefined {
    if (draft.length < MIN_TYPED || draft.includes("\n") || !completionQuery(draft, draft.length)) return
    const typed = draft.toLowerCase()
    const groups = new Map<string, { text: string; sends: number }>()
    let total = 0
    for (const { text } of this.entries.values()) {
      if (!text || text.slice(0, draft.length).toLowerCase() !== typed) continue
      total++
      const key = promptKey(text)
      const group = groups.get(key)
      if (group) group.sends++
      else groups.set(key, { text, sends: 1 })
    }
    const best = [...groups.values()].sort((a, b) => b.sends - a.sends)[0]
    if (!best || best.sends < MIN_SENDS || best.sends / total < MIN_SHARE) return
    const rest = best.text.slice(draft.length)
    if (rest.length < MIN_REMAINING || rest.length > MAX_REMAINING || !hasVisibleText(rest)) return
    if (blocked(best.text, new Set(ignored.map(normalizeWord)))) return
    return rest
  }

  forget(word: string): boolean {
    const key = normalizeWord(word)
    this.forgotten.add(key)
    let changed = false
    for (const entry of this.entries.values()) {
      if (!entry.text || !tokens(entry.text).includes(key)) continue
      entry.text = ""
      changed = true
    }
    return changed
  }

  clear(): void {
    this.entries.clear()
  }
}
