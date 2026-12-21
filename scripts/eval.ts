import { Database } from "bun:sqlite"
import { lstatSync, mkdirSync, realpathSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path"
import frequencies from "subtlex-word-frequencies"
import { VocabularyWindow } from "../src/boosts"
import { phraseTail } from "../src/phrase"
import { completionQuery, proseGrammar, type Grammar } from "../src/prose"
import { PersonalModel, WordPredictor, type Prediction } from "../src/predictor"
import { shellGrammar } from "../src/shell"

const args = process.argv.slice(2)
const flag = (name: string) => args.includes(name)
const value = (name: string) => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}
const split = value("--split") ?? "test"
if (split !== "val" && split !== "test") throw new Error("--split must be val or test")
const dbPath = value("--db") ?? join(homedir(), ".local/share/opencode/opencode.db")
const promptsPath = value("--prompts")
const freezePath = value("--freeze")
const measureAlternatives = flag("--alternatives")
const showReplacements = flag("--replacements")
const online = flag("--online")
const perPromptPath = value("--per-prompt")
const measurePhrases = flag("--phrases")
const EXPERIMENT_NAMES = ["keyboardAware", "boostRecent", "boostProject", "commandAwareShell"] as const
type ExperimentName = typeof EXPERIMENT_NAMES[number]
type ExperimentFlags = Record<ExperimentName, boolean>
const experimentalArg = args.find((arg) => arg === "--experimental" || arg.startsWith("--experimental="))
const selectedExperiments = new Set<ExperimentName>()
if (experimentalArg === "--experimental" || experimentalArg === "--experimental=all") {
  for (const name of EXPERIMENT_NAMES) selectedExperiments.add(name)
} else if (experimentalArg?.startsWith("--experimental=")) {
  for (const name of experimentalArg.slice("--experimental=".length).split(",")) {
    if (!name) continue
    if (!EXPERIMENT_NAMES.includes(name as ExperimentName)) throw new Error(`Unknown experiment: ${name}`)
    selectedExperiments.add(name as ExperimentName)
  }
}
const experiments = Object.fromEntries(EXPERIMENT_NAMES.map((name) => [name, selectedExperiments.has(name)])) as ExperimentFlags
const experimental = selectedExperiments.size > 0
const PHRASE_THRESHOLDS = [0.3, 0.5, 0.7]
const PHRASE_WORDS = 3

if (flag("--probes")) {
  const { printProbes, runProbes } = await import("./probes")
  const probes = runProbes()
  if (flag("--json")) console.log(JSON.stringify(probes))
  else printProbes(probes)
  process.exit(0)
}

if (flag("--bootstrap")) {
  const { bootstrapReport } = await import("./bootstrap")
  const index = args.indexOf("--bootstrap")
  const [before, after] = args.slice(index + 1, index + 3)
  if (!before || !after) throw new Error("--bootstrap requires <before.json> <after.json>")
  console.log(bootstrapReport(await Bun.file(before).json(), await Bun.file(after).json()))
  process.exit(0)
}

type Prompt = { id: string; text: string; session?: string; time?: number; project?: string }
type Corpus = { prose: Prompt[]; shell: Prompt[] }
const projectValue = (value: unknown): string | undefined =>
  typeof value === "string" && value && value !== "global" ? value : undefined
const withProject = (prompt: Prompt): Prompt => {
  const { project: raw, ...rest } = prompt
  const project = projectValue(raw)
  return project === undefined ? rest : { ...rest, project }
}

const usable = (row: any): row is Prompt =>
  typeof row?.id === "string" && typeof row.text === "string" && !!row.text.trim() && row.text.length <= 4000 && row.text.split("\n").length <= 12

function fromDatabase(): Corpus {
  const db = new Database(dbPath, { readonly: true })
  try {
    const columns = (db.query("PRAGMA table_info(session_v2)").all() as { name: string }[]).map((column) => column.name)
    const projectColumn = columns.includes("project_id") ? "project_id" : columns.includes("projectID") ? "projectID" : undefined
    const projectField = projectColumn ? `, s.${projectColumn} AS project` : ""
    const rows = (type: string, field: string) => db.query(
      `SELECT m.id AS id, json_extract(m.data, ?) AS text, m.session_id AS session, m.time_created AS time${projectField} FROM session_message m JOIN session_v2 s ON s.id = m.session_id ` +
      "WHERE m.type = ? AND s.parent_id IS NULL ORDER BY m.time_created, m.id",
    ).all(field, type).map((row) => withProject(row as Prompt)) as Prompt[]
    return { prose: rows("user", "$.text"), shell: rows("shell", "$.command") }
  } finally {
    db.close()
  }
}

async function fromFile(path: string): Promise<Corpus> {
  const data = await Bun.file(path).json()
  const ordered = (prompts: Prompt[]) =>
    prompts.every((prompt) => Number.isFinite(prompt?.time)) ? prompts.map((prompt, index) => ({ prompt, index })).sort((a, b) => a.prompt.time! - b.prompt.time! || a.index - b.index).map(({ prompt }) => prompt) : prompts
  const cleaned = (prompts: Prompt[]) => ordered(prompts).map(withProject)
  return Array.isArray(data) ? { prose: cleaned(data), shell: [] } : { prose: cleaned(data.prose ?? []), shell: cleaned(data.shell ?? []) }
}

function writeOutsideRepository(option: string, path: string, content: string): void {
  const root = dirname(realpathSync(import.meta.dir))
  const outsideRepo = (parent: string) => {
    const relation = relative(root, parent)
    if (relation !== ".." && !relation.startsWith(`..${sep}`) && !isAbsolute(relation)) throw new Error(`${option} must write outside the repository`)
    return parent
  }
  const name = basename(path)
  if (!name || name === "." || name === ".." || path.endsWith(sep)) throw new Error(`${option} requires a file path`)
  const parent = outsideRepo(ownerParent(option, dirname(path)))
  mkdirSync(parent, { recursive: true, mode: 0o700 })
  writeFileSync(join(outsideRepo(realpathSync(parent)), name), content, { flag: "wx", mode: 0o600 })
}

function ownerParent(option: string, path: string): string {
  let parent = isAbsolute(path) ? sep : realpathSync(process.cwd())
  for (const part of path.split(sep)) {
    if (part === "..") parent = dirname(parent)
    else if (part && part !== ".") {
      const child = join(parent, part)
      const entry = lstatSync(child, { throwIfNoEntry: false })
      parent = entry ? realpathSync(child) : child
      if (entry && !(entry.isSymbolicLink() ? statSync(parent) : entry).isDirectory()) throw new Error(`${option} parent must be a directory`)
    }
  }
  return parent
}

if (freezePath) {
  const corpus = fromDatabase()
  writeOutsideRepository("--freeze", freezePath, JSON.stringify(corpus))
  console.log(`froze ${corpus.prose.length} prompts and ${corpus.shell.length} shell commands to ${freezePath}`)
  process.exit(0)
}

const raw = promptsPath ? await fromFile(promptsPath) : fromDatabase()
const corpus = { prose: raw.prose.filter(usable), shell: raw.shell.filter(usable) }

function partition(prompts: Prompt[]) {
  const trainEnd = Math.floor(prompts.length * 0.64)
  const valEnd = Math.floor(prompts.length * 0.8)
  return split === "val"
    ? { train: prompts.slice(0, trainEnd), test: prompts.slice(trainEnd, valEnd) }
    : { train: prompts.slice(0, valEnd), test: prompts.slice(valEnd) }
}

function changesPrefix(prediction: Prediction, typed: string): boolean {
  return !prediction.word.startsWith(proseGrammar.normalize(typed))
}

type Typing = { keys: number; accepts: number; shown: number; wrong: number; accepted: number; extraWords: number }
type PhraseThreshold = number | "inline" | "inline-tab"

function typeOut(grammar: Grammar, predictor: WordPredictor, text: string, threshold?: PhraseThreshold): Typing {
  const typing: Typing = { keys: 0, accepts: 0, shown: 0, wrong: 0, accepted: 0, extraWords: 0 }
  const exact = (draft: string) => text.startsWith(draft) && !/^[\p{L}\p{N}\p{M}'’_-]/u.test(text.slice(draft.length, draft.length + 2))
  let cursor = 0
  while (cursor < text.length) {
    const query = completionQuery(text.slice(0, cursor), cursor, [], true, grammar)
    const top = query ? predictor.candidates(query)[0] : undefined
    let next = cursor + (text.codePointAt(cursor)! > 0xffff ? 2 : 1)
    if (top) {
      const word = text.slice(0, cursor - (top.replace ?? 0)) + top.suffix
      let draft = word
      let words = 0
      let tail = ""
      if (threshold === "inline" || threshold === "inline-tab") {
        tail = phraseTail(predictor, text.slice(0, cursor), top)
        draft += tail
        words = tail.split(" ").length - 1
      }
      while (grammar.prose && typeof threshold === "number" && words < PHRASE_WORDS) {
        const spaced = draft + " "
        const chained = completionQuery(spaced, spaced.length, [], true, grammar)
        const candidate = chained?.next ? predictor.candidates(chained)[0] : undefined
        if (!candidate || candidate.confidence < threshold) break
        draft = spaced + candidate.suffix
        words++
      }
      if (words && exact(draft)) {
        typing.shown++
        typing.accepted++
        typing.extraWords += words
        next = draft.length
      } else {
        if (words) {
          typing.shown++
          typing.wrong++
          if (threshold === "inline-tab" && exact(word)) typing.keys += [...tail].length
        }
        if (word.length > cursor && exact(word)) {
          typing.accepts++
          next = word.length
        }
      }
    }
    typing.keys++
    cursor = next
  }
  return typing
}

function evaluate(grammar: Grammar, prompts: Prompt[], examples: boolean) {
  const { train, test } = partition(prompts)
  let model = new PersonalModel(undefined, grammar)
  model.observe(train)
  const snapshot = model.snapshot()
  const predictor = new WordPredictor(grammar.prose ? frequencies : [], grammar, 0, {
    keyboardAware: experiments.keyboardAware, commandAwareShell: experiments.commandAwareShell,
  })
  predictor.setPersonal(snapshot)
  const window = grammar.prose && (experiments.boostRecent || experiments.boostProject) ? new VocabularyWindow() : undefined
  const evidence = (prompt: Prompt, index: number) => ({ ...prompt, created: prompt.time ?? index })
  window?.observe(train.map(evidence))
  let bigrams = new Map<string, number>(snapshot.bigrams)
  const wrongByPrefix: Record<string, number> = { "1": 0, "2": 0, "3": 0, "4+": 0 }
  const m = {
    train: train.length, test: test.length, words: 0, wordChars: 0,
    positions: 0, shown: 0, wrongShown: 0, wrongByPrefix,
    wordsTop1: 0, wordsTop5: 0, keysSaved: 0, prefixSaved: 0,
    nextPositions: 0, nextShown: 0, nextTop1: 0, nextWrong: 0, nextSaved: 0,
    bigramKnown: 0, bigramMissed: 0, bigramMissedNoSuggestion: 0, bigramMissedWrongList: 0,
    endPositions: 0, endShown: 0, endHarmless: 0, endWrong: 0,
    endWrongKinds: { longer: 0, apostrophe: 0, replacement: 0 },
    replaceChanging: 0, replacePreserving: 0, endReplaceChanging: 0,
    trailingPositions: 0, trailingShown: 0, trailingDuplicate: 0,
  }
  const missed = new Map<string, number>()
  const alternatives = { wordsTop3: 0, wordsTop3WithSummon: 0, automaticSaved: 0, cycleSaved: 0, netSaved: 0, cyclePresses: 0, summonPresses: 0, acceptPresses: 0 }
  const phrases = {
    chars: 0,
    single: { keys: 0, accepts: 0 },
    thresholds: (grammar.prose ? [...PHRASE_THRESHOLDS, "inline" as const, "inline-tab" as const] : []).map((threshold) => ({ threshold, keys: 0, accepts: 0, shown: 0, wrong: 0, accepted: 0, extraWords: 0 })),
  }
  const rows: number[][] = []
  const tally = () => [
    m.wrongShown, m.prefixSaved, m.nextSaved, m.nextWrong, m.endWrong, alternatives.netSaved,
    m.words, m.wordsTop1, m.nextShown, m.nextTop1, m.keysSaved,
  ]
  for (const prompt of test) {
    if (window) predictor.setBoosts(window.boosts(experiments.boostRecent, experiments.boostProject ? prompt.project : undefined))
    const before = tally()
    let cursor = 0
    let query: ReturnType<typeof completionQuery>
    let candidates: Prediction[] = []
    function replayTo(offset: number) {
      while (cursor < offset) {
        const previous = cursor
        cursor += prompt.text.codePointAt(cursor)! > 0xffff ? 2 : 1
        const text = prompt.text.slice(0, cursor)
        const last = candidates[0]
        query = completionQuery(text, cursor, [], true, grammar)
        candidates = query ? predictor.candidates(query) : []
        if (query && !query.next && last && !last.replace) {
          const typed = text.slice(previous)
          if (last.suffix.startsWith(typed) && typed.length < last.suffix.length) {
            const sticky = { ...last, suffix: last.suffix.slice(typed.length) }
            candidates = [sticky, ...candidates.filter((candidate) => candidate.word !== sticky.word)]
          }
        }
      }
      return { query, candidates }
    }
    for (const sequence of grammar.sequences(prompt.text)) {
      for (let index = 0; index < sequence.length; index++) {
        const { text: word, start, end } = sequence[index]
        const chars = [...prompt.text.slice(start, end)]
        const length = chars.length
        const target = prompt.text.slice(0, end)
        const matches = (prediction: Prediction, offset: number) =>
          prompt.text.slice(0, offset - (prediction.replace ?? 0)) + prediction.suffix === target
        let top3 = false
        let top3WithSummon = false
        let automaticSaved = 0
        let cycleSaved = 0
        let best = { saved: 0, cycles: 0, summons: 0 }
        const measure = (position: NonNullable<typeof query>, visible: Prediction[], offset: number, remaining: number) => {
          if (!visible.length && !measureAlternatives) return
          const summons = visible.length ? 0 : 1
          const choices = visible.length ? visible : predictor.candidates(position, 5, true)
          const rank = choices.findIndex((prediction) => matches(prediction, offset))
          if (rank < 0) return
          top3 ||= !summons && rank < 3
          top3WithSummon ||= rank < 3
          const cycles = Math.min(rank, choices.length - rank)
          const saved = remaining - 1 - cycles - summons
          if (!summons) {
            cycleSaved = Math.max(cycleSaved, saved)
            if (!cycles) automaticSaved = Math.max(automaticSaved, saved)
          }
          if (saved > best.saved || (saved > 0 && saved === best.saved && cycles + summons < best.cycles + best.summons)) {
            best = { saved, cycles, summons }
          }
        }
        m.words++
        m.wordChars += length
        const next = replayTo(start)
        if (index > 0 && next.query?.next) {
          measure(next.query, next.candidates, start, length)
          m.nextPositions++
          if (next.candidates.length) {
            m.nextShown++
            if (matches(next.candidates[0], start)) {
              m.nextTop1++
              m.nextSaved += Math.max(0, length - 1)
            } else m.nextWrong++
          }
          if ((bigrams.get(`${sequence[index - 1].text}\0${word}`) ?? 0) >= 2) {
            m.bigramKnown++
            if (!next.candidates.some((candidate) => matches(candidate, start))) {
              m.bigramMissed++
              if (next.candidates.length) m.bigramMissedWrongList++
              else m.bigramMissedNoSuggestion++
            }
          }
        }
        let first = -1
        let top5 = false
        let offset = start
        for (let k = 1; k < length; k++) {
          offset += chars[k - 1].length
          const { query, candidates } = replayTo(offset)
          if (!query || query.next) continue
          measure(query, candidates, offset, length - k)
          m.positions++
          if (!candidates.length) continue
          m.shown++
          if (matches(candidates[0], offset)) {
            if (first < 0) first = k
          } else {
            if (candidates[0].replace) m[changesPrefix(candidates[0], query.prefix) ? "replaceChanging" : "replacePreserving"]++
            m.wrongShown++
            wrongByPrefix[k >= 4 ? "4+" : String(k)]++
          }
          if (candidates.slice(0, 5).some((candidate) => matches(candidate, offset))) top5 = true
        }
        const { query: ending, candidates: endCandidates } = replayTo(end)
        if (ending && !ending.next) {
          m.endPositions++
          if (endCandidates.length) {
            m.endShown++
            if (matches(endCandidates[0], end)) m.endHarmless++
            else {
              m.endWrong++
              const top = endCandidates[0]
              const typed = grammar.normalize(ending.prefix)
              if (!top.replace) m.endWrongKinds.longer++
              else if (top.word.replaceAll("'", "") === typed) m.endWrongKinds.apostrophe++
              else m.endWrongKinds.replacement++
              if (top.replace && changesPrefix(top, ending.prefix)) m.endReplaceChanging++
            }
          }
        }
        if (first > 0) {
          m.wordsTop1++
          m.prefixSaved += Math.max(0, length - first - 1)
        } else if (examples && length >= 3) missed.set(word, (missed.get(word) ?? 0) + 1)
        if (top5) m.wordsTop5++
        m.keysSaved += automaticSaved
        if (measureAlternatives) {
          alternatives.wordsTop3 += Number(top3)
          alternatives.wordsTop3WithSummon += Number(top3WithSummon)
          alternatives.automaticSaved += automaticSaved
          alternatives.cycleSaved += cycleSaved
          alternatives.netSaved += best.saved
          alternatives.cyclePresses += best.cycles
          alternatives.summonPresses += best.summons
          alternatives.acceptPresses += Number(best.saved > 0)
        }
      }
    }
    if (!grammar.prose) {
      const spaced = prompt.text.replace(/\s+$/, "") + " "
      const trailingQuery = completionQuery(spaced, spaced.length, [], false, grammar)
      if (trailingQuery?.next) {
        m.trailingPositions++
        const trailing = predictor.candidates(trailingQuery, 1)
        if (trailing.length) {
          m.trailingShown++
          if (trailingQuery.words?.some((word) => word.text === trailing[0].word)) m.trailingDuplicate++
        }
      }
    }
    if (measurePhrases) {
      phrases.chars += [...prompt.text].length
      const single = typeOut(grammar, predictor, prompt.text)
      phrases.single.keys += single.keys
      phrases.single.accepts += single.accepts
      for (const entry of phrases.thresholds) {
        const typing = typeOut(grammar, predictor, prompt.text, entry.threshold)
        for (const key of ["keys", "accepts", "shown", "wrong", "accepted", "extraWords"] as const) entry[key] += typing[key]
      }
    }
    const after = tally()
    rows.push(after.map((count, index) => count - before[index]))
    if (online) {
      window?.observe([evidence(prompt, train.length + rows.length - 1)])
      model.observe([prompt])
      const learned = model.snapshot()
      model = new PersonalModel(learned, grammar)
      predictor.setPersonal(learned)
      bigrams = new Map(learned.bigrams)
    }
  }
  const seen = new Map<string, number>()
  const sessions = test.every((prompt) => prompt.session !== undefined)
    ? test.map((prompt) => seen.get(prompt.session!) ?? (seen.set(prompt.session!, seen.size), seen.size - 1))
    : undefined
  return { ...m, rows, sessions, alternatives: measureAlternatives ? alternatives : undefined, phrases: measurePhrases ? phrases : undefined, missedWords: examples ? [...missed].sort((a, b) => b[1] - a[1]).slice(0, 15) : undefined }
}

const PER_PROMPT_METRICS = ["wrongShown", "prefixSaved", "nextSaved", "nextWrong", "endWrong", "netSaved", "words", "wordsTop1", "nextShown", "nextTop1", "keysSaved"]
const examples = flag("--examples")
const result = {
  split,
  source: promptsPath ?? dbPath,
  experimental,
  experiments,
  online,
  alternatives: measureAlternatives,
  prose: evaluate(proseGrammar, corpus.prose, examples),
  shell: evaluate(shellGrammar, corpus.shell, examples),
}

if (perPromptPath) {
  writeOutsideRepository("--per-prompt", perPromptPath, JSON.stringify({ metrics: PER_PROMPT_METRICS, split, online, alternatives: measureAlternatives, prose: result.prose.rows, shell: result.shell.rows, sessions: result.prose.sessions }))
}

if (flag("--json")) {
  console.log(JSON.stringify(result))
} else {
  console.log(`source: ${result.source}`)
  console.log(`replay: ${online ? "score then learn (each test prompt is learned after it is scored)" : "trained once on the training prompts"}`)
  console.log(`split: ${split} (train on the oldest ${split === "val" ? 64 : 80}%, report on the next ${split === "val" ? 16 : 20}%)`)
  console.log("complete-word positions: wrong = accepting the top suggestion changes the typed word (longer-word offer, apostrophe or typo replacement); harmless = accepting leaves the typed text unchanged")
  console.log("net keys saved (code points): per word, the most keys the automatic top-1 suggestion saves at any one position (a word is counted once)")
  console.log("gross chars saved, not additive: prefix = word length - prefix typed - 1 at the first prefix whose top-1 is right; next-word = word length - 1 when top-1 is right")
  if (measureAlternatives) console.log("alternatives: best available action per word, assuming the list fits and the intended candidate is known")
  if (measurePhrases) console.log(`phrases: greedy typing, one key per character or accept; chained next words (up to ${PHRASE_WORDS}) are shown while each step's confidence meets the threshold. inline uses the shipped phraseTail policy (Right on a wrong tail); inline-tab charges deletions for a wrong extra tail`)
  for (const name of ["prose", "shell"] as const) {
    const m = result[name]
    console.log(`\n${name}: train ${m.train}, test ${m.test} prompts, ${m.words} words`)
    if (!m.words) continue
    const rows: [string, string | number][] = [
      ["net keys saved, automatic", m.keysSaved],
      ["prefix positions", m.positions],
      ["shown", m.shown],
      ["wrong shown", m.wrongShown],
      ["wrong at prefix 1/2/3/4+", Object.values(m.wrongByPrefix).join(" / ")],
      ["words completed by top-1", `${m.wordsTop1} of ${m.words}`],
      ["words within top-5", `${m.wordsTop5} of ${m.words}`],
      ["gross chars saved, prefix", m.prefixSaved],
      ["gross chars saved, next-word", m.nextSaved],
      ["next-word shown / top-1 / wrong", `${m.nextShown} / ${m.nextTop1} / ${m.nextWrong}`],
      ["complete-word positions", m.endPositions],
      ["  shown / harmless / wrong", `${m.endShown} / ${m.endHarmless} / ${m.endWrong}`],
      ["  longer / apostrophe / replaced", Object.values(m.endWrongKinds).join(" / ")],
      ...(name === "shell" ? [[
        "trailing-space suggestions", `${m.trailingShown} shown / ${m.trailingDuplicate} duplicate of ${m.trailingPositions}`,
      ] as [string, string]] : []),
      ...(showReplacements ? [
        ["wrong replacements in a word", `${m.replaceChanging} changing the prefix / ${m.replacePreserving} preserving it`],
        ["wrong replacements at word end", `${m.endReplaceChanging} changing the prefix`],
      ] as [string, string][] : []),
      ["known bigram missing target", `${m.bigramMissed} of ${m.bigramKnown}`],
      ["  no suggestion / wrong list", `${m.bigramMissedNoSuggestion} / ${m.bigramMissedWrongList}`],
    ]
    for (const [label, count] of rows) console.log(`  ${label.padEnd(34)}${count}`)
    if (m.alternatives) {
      const a = m.alternatives
      console.log(`  top-3 words, visible / summoned  ${a.wordsTop3} / ${a.wordsTop3WithSummon} of ${m.words} (summoned includes visible)`)
      console.log(`  net saved, automatic / cycle / summon  ${a.automaticSaved} / ${a.cycleSaved} / ${a.netSaved}`)
      console.log(`  presses, accept / cycle / summon  ${a.acceptPresses} / ${a.cyclePresses} / ${a.summonPresses}`)
    }
    if (m.phrases) {
      const p = m.phrases
      console.log(`  phrases, keys for ${p.chars} chars  single-word ${p.single.keys} (${p.single.accepts} accepts)`)
      for (const e of p.thresholds) {
        const delta = e.keys - p.single.keys
        console.log(`  phrases at ${e.threshold}  keys ${e.keys} (${delta > 0 ? "+" : ""}${delta}), shown ${e.shown}, wrong ${e.wrong}, accepted ${e.accepted} (+${e.extraWords} words)`)
      }
    }
    if (m.missedWords) console.log(`  top missed words: ${m.missedWords.map(([word, count]) => `${word}:${count}`).join(" ")}`)
  }
}
