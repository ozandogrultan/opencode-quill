/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode/plugin/tui"
import { InputRenderable, TextareaRenderable, type BoxRenderable } from "@opentui/core"
import { createEffect, createRoot, createSignal, onCleanup, untrack } from "solid-js"
import { unwrap } from "solid-js/store"
import frequencies from "subtlex-word-frequencies"
import { VocabularyWindow } from "./boosts"
import { normalizeWord, proseGrammar, type Grammar } from "./prose"
import { ComposerGhost, dimGhostColor, findComposer, opaqueBackground } from "./ghost"
import { completionLayer, displayShortcut } from "./keymap"
import { parseQuillCommand, resolveOptions } from "./options"
import { emptySnapshot, forgetWord, PersonalModel, WordPredictor } from "./predictor"
import { PromptMemory } from "./prompts"
import { shellGrammar } from "./shell"
import { mergeUsage, usageBreakdown, usageFor, usageSummary, usageTotal, type UsageCounts } from "./usage"

export default Plugin.define({
  id: "quill",
  setup(context) {
    const options = resolveOptions(context.options)
    if (options.warnings.length) context.ui.toast.show({ title: "Quill", message: options.warnings.join("\n"), variant: "warning" })
    const [settings, setSettings] = context.storage.store("settings", {
      initial: {
        enabled: options.enabled, shell: options.completeShell,
        dictionary: [] as string[], ignored: [] as string[],
        privatePeriods: [] as { start: number; end: number | null }[],
      },
    })
    const [learning, setLearning] = context.storage.store("learning", {
      initial: { snapshot: emptySnapshot() },
    })
    const [shellLearning, setShellLearning] = context.storage.store("shell", {
      initial: { snapshot: emptySnapshot() },
    })
    const [usage, setUsage] = context.storage.store("usage", {
      initial: { since: null as number | null, counts: {} as UsageCounts, resets: 0 },
    })
    const predictor = new WordPredictor(frequencies, proseGrammar, options.minSuggestedWordLength, options)
    const shellPredictor = new WordPredictor([], shellGrammar, options.minSuggestedWordLength, options)
    const vocabulary = options.boostRecent || options.boostProject ? new VocabularyWindow() : undefined
    const wholeAccept = options.acceptKeys.some((key) => key.toLowerCase() === "tab")
    const promptMemory = options.completePrompts && wholeAccept ? new PromptMemory() : undefined
    const [windowRevision, refreshWindow] = createSignal(0)
    const composers = new Map<string, { marker: BoxRenderable; mode: () => "normal" | "shell" }>()
    const seeded = new Set<string>()
    const inFlight = new Map<string, { pending: boolean; announce: boolean }>()
    const [revision, setRevision] = createSignal(0)
    let ghost: ComposerGhost | undefined
    let disposed = false
    let warned = false
    let resetVersion = 0
    let promptsLoaded = false
    let saved: UsageCounts = {}
    let unsaved: UsageCounts = {}
    let usageGeneration = 0
    let usageDiscard = 0
    let usageResets = usage.resets ?? 0
    let usageQueue: Promise<void> = Promise.resolve()
    let usageWarned = false
    let usageRestore: UsageCounts | undefined
    let clearedAt: number | undefined
    let clearedKnown = false

    const hasUsage = (counts: UsageCounts) => Boolean(usageTotal(counts).shown || usageTotal(counts).accepted || usageTotal(counts).dismissed)
    const stashUsage = (counts: UsageCounts) => {
      if (usageRestore) usageRestore = mergeUsage(usageRestore, counts)
    }
    const warnUsage = (error: unknown) => {
      if (usageWarned || disposed) return
      usageWarned = true
      context.ui.toast.show({ title: "Quill", message: `Usage counts could not be saved (${error instanceof Error ? error.message : String(error)}); they will be retried.`, variant: "warning" })
    }

    const recordUsage = async (counts: UsageCounts, generation: number, resets: number) => {
      if (generation !== usageGeneration) return stashUsage(counts)
      const discard = usageDiscard
      try {
        let applied = false
        let stale = false
        await setUsage((draft) => {
          if (generation !== usageGeneration) return
          stale = (draft.resets ?? 0) > resets
          if (stale) return
          applied = true
          draft.since ??= Date.now()
          draft.counts = mergeUsage(unwrap(draft.counts) ?? {}, counts)
        })
        if (applied) { if (discard === usageDiscard) saved = mergeUsage(saved, counts) }
        else if (!stale) stashUsage(counts)
      } catch (error) {
        if (generation === usageGeneration) unsaved = mergeUsage(counts, unsaved)
        else stashUsage(counts)
        warnUsage(error)
      }
    }

    const saveUsage = (): Promise<void> => {
      const counts = unsaved
      if (!hasUsage(counts)) return usageQueue
      unsaved = {}
      const generation = usageGeneration
      const resets = usageResets
      usageQueue = usageQueue.then(() => recordUsage(counts, generation, resets)).catch(() => {})
      return usageQueue
    }

    const clearUsage = (): Promise<void> => {
      usageGeneration++
      const generation = usageGeneration
      const before = unsaved
      unsaved = {}
      usageRestore = mergeUsage(usageRestore ?? {}, before)
      const reset = usageQueue.then(async () => {
        if (generation !== usageGeneration) return
        let applied = false
        await setUsage((draft) => {
          if (generation !== usageGeneration) return
          applied = true
          draft.since = null
          draft.counts = {}
          usageResets = (draft.resets ?? 0) + 1
          draft.resets = usageResets
        })
        if (!applied) return
        saved = {}
        usageRestore = undefined
      })
      const handled = reset.catch((error) => {
        usageResets = usage.resets ?? 0
        if (generation === usageGeneration) {
          unsaved = mergeUsage(usageRestore ?? {}, unsaved)
          usageRestore = undefined
        }
        throw error
      })
      usageQueue = handled.catch(() => {})
      return handled
    }

    const discardUsage = () => {
      usageGeneration++
      usageDiscard++
      usageRestore = undefined
      saved = {}
      unsaved = {}
    }

    const shellEnabled = () => settings.shell !== false
    const privateMode = () => settings.privatePeriods?.at(-1)?.end === null
    const canLearn = () => !disposed && settings.enabled && !privateMode()
    const permitted = (created: number | undefined, cutoff?: number) => {
      const periods = settings.privatePeriods
      if (created === undefined) return cutoff === undefined && !periods?.length
      if (cutoff !== undefined && created < cutoff) return false
      return !periods?.some(({ start, end }) => created >= start && (end === null || created <= end))
    }

    const routeKey = () => {
      const route = context.ui.router.current()
      return route.type === "home" ? "home" : route.type === "session" ? route.sessionID : undefined
    }

    let found: { marker: BoxRenderable; editor: TextareaRenderable | undefined; text: string } | undefined
    const currentEditor = () => {
      const key = routeKey()
      const composer = key && composers.get(key)
      if (!composer) return
      const cached = found?.marker === composer.marker && found.editor
      if (cached && !cached.isDestroyed && !composer.marker.isDestroyed && cached.parent && !cached.parent.isDestroyed && cached.plainText === found!.text) return cached
      const editor = findComposer(composer.marker, (node): node is TextareaRenderable => node instanceof TextareaRenderable && !(node instanceof InputRenderable))
      found = { marker: composer.marker, editor, text: editor?.plainText ?? "" }
      return editor
    }

    const syncEditor = () => {
      if (disposed) return
      const editor = currentEditor()
      if (ghost?.editor === editor) return
      ghost?.dispose()
      ghost = editor && new ComposerGhost(editor, predictor, () => {
        const key = routeKey()
        const shell = !!key && composers.get(key)?.mode() === "shell"
        return {
          editor,
          normal: !!key && composers.has(key),
          focused: context.renderer.currentFocusedEditor,
          mode: context.keymap.mode.current(),
          shell,
          selected: context.renderer.hasSelection,
          enabled: !disposed && settings.enabled && (!shell || shellEnabled()) && currentEditor() === editor,
        }
      }, () => dimGhostColor(context.theme.text.muted), context.renderer, options.completeAtLineEnd, shellPredictor, () => {
        const shortcut = (id: string) => displayShortcut(context.keymap.shortcuts(id))
        const { text, background } = context.theme
        return {
          summon: shortcut("quill.summon"),
          cycle: !!(shortcut("quill.next") || shortcut("quill.previous")),
          accept: ((options.completePhrases || options.completePrompts) && shortcut("quill.acceptPhrase")) || shortcut("quill.accept"),
          dismiss: shortcut("quill.dismiss"),
          colors: {
            text: text.base,
            muted: text.muted,
            background: opaqueBackground([background.raised.base, background.base], text.base),
          },
        }
      }, (kind) => privateMode() ? undefined : usageFor(unsaved, kind), options.completePhrases && wholeAccept,
      promptMemory && ((draft) => promptMemory.complete(draft, settings.ignored ?? [])))
    }

    const sessionInfo = (sessionID: string) =>
      context.data.session.get?.(sessionID) ?? context.data.session.list().find((session) => session.id === sessionID)

    type Candidate = { id: string; text: string; created?: number }
    type Item = { sessionID: string; version: number; candidates: Candidate[] }
    const newBatch = () => ({ active: 1, prose: [] as Item[], shell: [] as Item[] })
    type Batch = ReturnType<typeof newBatch>

    const commit = async (store: typeof learning, update: typeof setLearning, grammar: Grammar, items: Item[], allowed: () => boolean = () => true) => {
      if (!canLearn() || !allowed() || !items.some((item) => item.candidates.length)) return
      const snapshot = unwrap(store.snapshot)
      const seen = new Set(snapshot.seen)
      const fresh = (prompt: Candidate) => !seen.has(prompt.id) && permitted(prompt.created, snapshot.clearedAt)
      const todo = items.filter((item) => item.version === resetVersion && item.candidates.some(fresh))
      if (todo.length) await update((draft) => {
        if (!canLearn() || !allowed()) return
        const latest = new PersonalModel(unwrap(draft.snapshot), grammar)
        let changed = false
        for (const item of todo) {
          if (item.version !== resetVersion) continue
          const session = sessionInfo(item.sessionID)
          if (!session || session.parentID) continue
          const cutoff = latest.clearedAt
          const prompts = item.candidates
            .filter((prompt) => permitted(prompt.created, cutoff))
            .map(({ id, text }) => ({ id, text }))
          if (latest.observe(prompts)) changed = true
        }
        if (changed) draft.snapshot = latest.snapshot()
      })
      if ((!vocabulary && !promptMemory) || !grammar.prose || !canLearn()) return
      const current = unwrap(store.snapshot)
      const retained = todo.length ? new Set(current.seen) : seen
      const prompts = items.flatMap((item) => {
        const session = sessionInfo(item.sessionID)
        if (item.version !== resetVersion || !session || session.parentID) return []
        return item.candidates
          .filter((prompt) => retained.has(prompt.id) && permitted(prompt.created, current.clearedAt))
          .map((prompt) => ({ ...prompt, project: session.projectID }))
      })
      if (promptMemory?.observe(prompts)) ghost?.invalidate()
      if (vocabulary?.observe(prompts, current.words)) refreshWindow((value) => value + 1)
    }

    const leaveBatch = async (group: Batch) => {
      if (--group.active > 0) return
      await Promise.allSettled([
        commit(learning, setLearning, proseGrammar, group.prose),
        commit(shellLearning, setShellLearning, shellGrammar, group.shell, shellEnabled),
      ])
    }

    const learn = async (sessionID: string, announce = true, batch?: Batch) => {
      if (!canLearn()) return
      if (sessionInfo(sessionID)?.parentID) return
      const active = inFlight.get(sessionID)
      if (active) {
        if (announce) {
          active.pending = true
          active.announce = true
        }
        return
      }
      const state = { pending: false, announce }
      inFlight.set(sessionID, state)
      try {
        do {
          state.pending = false
          const version = resetVersion
          const shouldAnnounce = state.announce
          state.announce = false
          const group = batch
          batch = undefined
          if (group) group.active++
          try {
            await Promise.all([context.data.session.sync?.(sessionID), context.data.session.message.sync(sessionID)])
            if (!canLearn()) return
            if (sessionInfo(sessionID)?.parentID) return
            if (version !== resetVersion) continue
            const messages = context.data.session.message.list(sessionID)
            const prose = messages
              .filter((message) => message.type === "user")
              .slice(-200)
              .map((message) => ({ id: `${sessionID}:${message.id}`, text: message.text, created: message.time?.created }))
            const shell = shellEnabled()
              ? messages
                .flatMap((message) => message.type === "shell" ? [{ id: `${sessionID}:${message.id}`, text: message.command, created: message.time.created }] : [])
                .slice(-200)
              : []
            const proseItem = { sessionID, version, candidates: prose }
            const shellItem = { sessionID, version, candidates: shell }
            if (group) {
              group.prose.push(proseItem)
              group.shell.push(shellItem)
            } else {
              await commit(learning, setLearning, proseGrammar, [proseItem])
              await commit(shellLearning, setShellLearning, shellGrammar, [shellItem], shellEnabled)
            }
          } catch (error) {
            if (shouldAnnounce && !disposed && version === resetVersion && !warned) {
              warned = true
              context.ui.toast.show({ title: "Quill", message: `History learning unavailable (${sessionID}: ${error instanceof Error ? error.message : String(error)}); vocabulary completion is still active.`, variant: "warning" })
            }
          } finally {
            if (group) void leaveBatch(group)
          }
        } while (state.pending && canLearn())
      } finally {
        inFlight.delete(sessionID)
      }
    }

    const loadPrompts = async (memory: PromptMemory) => {
      const version = resetVersion
      const cancelled = () => {
        if (version !== resetVersion || disposed) return true
        if (canLearn()) return false
        promptsLoaded = false
        return true
      }
      const { data: sessions } = await context.client.session.list({ parentID: null, order: "desc", limit: 100 })
      if (cancelled()) return
      const prompts: { id: string; text: string; created: number }[] = []
      let failed = 0
      let firstError: unknown
      for (let index = 0; index < sessions.length; index += 10) {
        if (cancelled()) return
        const batch = await Promise.allSettled(sessions.slice(index, index + 10).map(async (session) => {
          const { data } = await context.client.message.list({ sessionID: session.id, type: "user", order: "desc", limit: 100 })
          return data.flatMap((message) => message.type === "user" ? [{ id: `${session.id}:${message.id}`, text: message.text, created: message.time.created }] : [])
        }))
        for (const result of batch) {
          if (result.status === "fulfilled") prompts.push(...result.value)
          else {
            failed++
            firstError ??= result.reason
          }
        }
      }
      if (cancelled()) return
      if (sessions.length && failed === sessions.length) throw firstError
      const cutoff = unwrap(learning.snapshot).clearedAt
      if (memory.observe(prompts.filter((prompt) => permitted(prompt.created, cutoff)))) ghost?.invalidate()
    }
    const clearHistory = async () => {
      try {
        await clearUsage()
      } catch (error) {
        context.ui.toast.show({ title: "Quill", message: `Usage counts could not be reset (${error instanceof Error ? error.message : String(error)}); history was not cleared.`, variant: "warning" })
        return
      }
      resetVersion++
      for (const state of inFlight.values()) {
        state.pending = false
        state.announce = false
      }
      const cleared = { ...emptySnapshot(), clearedAt: Date.now() }
      vocabulary?.clear()
      promptMemory?.clear()
      refreshWindow((value) => value + 1)
      predictor.setPersonal(cleared)
      shellPredictor.setPersonal(cleared)
      await setLearning((draft) => { draft.snapshot = cleared })
      await setShellLearning((draft) => { draft.snapshot = cleared })
      ghost?.invalidate()
      context.ui.toast.show({ title: "Quill", message: "Word autocomplete history cleared" })
    }

    const clearCasing = async () => {
      const next = { ...unwrap(learning.snapshot), forms: [] }
      predictor.setPersonal(next)
      await setLearning((draft) => { draft.snapshot = { ...unwrap(draft.snapshot), forms: [] } })
      ghost?.invalidate()
      context.ui.toast.show({ title: "Quill", message: "Learned word casing cleared" })
    }

    const disposeEffects = createRoot((dispose) => {
      if (promptMemory) createEffect(() => {
        if (!canLearn() || promptsLoaded) return
        promptsLoaded = true
        untrack(() => {
          loadPrompts(promptMemory).catch((error) => {
            promptsLoaded = false
            if (!disposed) context.ui.toast.show({ title: "Quill", message: `Past prompts unavailable: ${error instanceof Error ? error.message : String(error)}`, variant: "warning" })
          })
        })
      })
      if (vocabulary) createEffect(() => {
        windowRevision()
        const route = context.ui.router.current()
        const rawProject = options.boostProject && route.type === "session" ? sessionInfo(route.sessionID)?.projectID : undefined
        const project = rawProject && rawProject !== "global" ? rawProject : undefined
        if (predictor.setBoosts(vocabulary.boosts(options.boostRecent, project))) ghost?.invalidate()
      })
      createEffect(() => {
        const dictionary = [...(settings.dictionary ?? []), ...options.dictionary]
        if (predictor.setVocabulary(dictionary, settings.ignored ?? [])) ghost?.invalidate()
      })
      createEffect(() => {
        const resets = usage.resets ?? 0
        if (resets <= usageResets) return
        usageResets = resets
        discardUsage()
      })
      createEffect(() => {
        const snapshot = learning.snapshot
        snapshot.seen.length
        snapshot.seen.at(-1)
        if (clearedKnown && snapshot.clearedAt !== clearedAt) {
          resetVersion++
          promptMemory?.clear()
          ghost?.invalidate()
        }
        clearedAt = snapshot.clearedAt
        clearedKnown = true
        if (predictor.setPersonal(unwrap(snapshot))) ghost?.invalidate()
      })
      createEffect(() => {
        const snapshot = shellLearning.snapshot
        snapshot.seen.length
        snapshot.seen.at(-1)
        if (shellPredictor.setPersonal(unwrap(snapshot))) ghost?.invalidate()
      })
      createEffect(() => {
        revision()
        routeKey()
        settings.enabled
        settings.shell
        privateMode()
        context.keymap.mode.current()
        syncEditor()
        ghost?.invalidate()
      })
      createEffect(() => {
        if (!canLearn()) {
          seeded.clear()
          return
        }
        const route = context.ui.router.current()
        const group = newBatch()
        try {
          if (route.type === "session") untrack(() => { void learn(route.sessionID, false, group) })
          if (seeded.size >= 8) return
          for (const session of context.data.session.list().filter((session) => !session.parentID).sort((a, b) => b.time.updated - a.time.updated).slice(0, 8)) {
            if (seeded.has(session.id)) continue
            seeded.add(session.id)
            untrack(() => { void learn(session.id, false, group) })
          }
        } finally {
          void leaveBatch(group)
        }
      })
      return dispose
    })

    const beforeRender = async () => { syncEditor() }
    context.renderer.setFrameCallback(beforeRender)
    const offStarted = context.data.on("session.execution.started", (event) => {
      void saveUsage()
      void learn(event.data.sessionID)
    })
    const offSucceeded = context.data.on("session.execution.succeeded", (event) => { void learn(event.data.sessionID) })
    const offDelivered = context.data.on("session.inbox.delivered", (event) => { void learn(event.data.sessionID) })

    context.keymap.layer(() => completionLayer(options, () => ghost))
    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "quill.toggle",
          title: `Word autocomplete: ${settings.enabled ? "on" : "off"}${privateMode() ? " (private)" : ""}`,
          description: "Toggle local word suggestions",
          group: "Prompt",
          palette: true,
          slash: { name: "quill", arguments: true },
          run: async (input) => {
            const command = parseQuillCommand(input)
            const notify = (message: string) => context.ui.toast.show({ title: "Quill", message })
            if (command.type === "stats") {
              await saveUsage()
              const prose = learning.snapshot
              const shell = shellLearning.snapshot
              const all = mergeUsage(usage.counts ?? {}, unsaved)
              const since = new Date(usage.since ?? Date.now()).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
              notify([
                `Learning: ${privateMode() ? "private" : settings.enabled ? "on" : "off"}`,
                `Prose: ${prose.words.length} words, ${prose.bigrams.length} bigrams, ${prose.trigrams.length} trigrams`,
                `Shell: ${shell.words.length} words · ${prose.seen.length + shell.seen.length} messages total`,
                `This run: ${usageSummary(usageTotal(mergeUsage(saved, unsaved)))}`,
                `Since ${since}: ${usageSummary(usageTotal(all))}`,
                ...usageBreakdown(all),
              ].join("\n"))
              return
            }
            if (command.type === "private") {
              const now = Date.now()
              await setSettings((draft) => {
                const periods = draft.privatePeriods ?? []
                const last = periods.at(-1)
                if (command.value && last?.end !== null) draft.privatePeriods = [...periods, { start: now, end: null }]
                if (!command.value && last?.end === null) last.end = now
              })
              notify(command.value ? "Private mode on: learning and usage counters paused" : "Private mode off")
              return
            }
            if (command.type === "clearShell") {
              const cleared = { ...emptySnapshot(), clearedAt: Date.now() + 1 }
              await setShellLearning((draft) => { draft.snapshot = cleared })
              shellPredictor.setPersonal(cleared)
              ghost?.invalidate()
              notify("Shell autocomplete history cleared")
              return
            }
            if ("word" in command) {
              const key = normalizeWord(command.word)
              await setSettings((draft) => {
                if (command.type === "add" || command.type === "forget") {
                  const rest = (draft.dictionary ?? []).filter((word) => normalizeWord(word) !== key)
                  draft.dictionary = command.type === "add" ? [...rest, command.word] : rest
                }
                if (command.type !== "forget") {
                  const rest = (draft.ignored ?? []).filter((word) => word !== key)
                  draft.ignored = command.type === "ignore" ? [...rest, key] : rest
                }
              })
              if (command.type === "forget") {
                await setLearning((draft) => { draft.snapshot = forgetWord(unwrap(draft.snapshot), key) })
                vocabulary?.forget(key)
                promptMemory?.forget(key)
                refreshWindow((value) => value + 1)
                predictor.setPersonal(unwrap(learning.snapshot))
              }
              ghost?.invalidate()
              const labels = { add: "Added to dictionary", forget: "Forgot learned word", ignore: "Suggestions blocked", unignore: "Suggestions allowed" }
              notify(`${labels[command.type]}: ${command.word}`)
              return
            }
            if (command.type === "clear") {
              await clearHistory()
              return
            }
            if (command.type === "casing") {
              await clearCasing()
              return
            }
            if (command.type === "shell") {
              await setSettings((draft) => { draft.shell = command.value })
              ghost?.invalidate()
              context.ui.toast.show({ title: "Quill", message: `Shell autocomplete: ${command.value ? "on" : "off"}` })
              return
            }
            if (command.type === "invalid") {
              context.ui.toast.show({ title: "Quill", message: "Use /quill [on|off], shell or private on|off, stats, clear [shell|casing], or add|forget|ignore|unignore <word>", variant: "warning" })
              return
            }
            const enabled = command.type === "enable" ? command.value : !settings.enabled
            await setSettings((draft) => { draft.enabled = enabled })
            ghost?.invalidate()
            context.ui.toast.show({ title: "Quill", message: `Word autocomplete: ${enabled ? "on" : "off"}` })
          },
        },
        {
          id: "quill.clear",
          title: "Clear word autocomplete history",
          description: "Reset learned vocabulary, n-grams, and prompt transitions",
          group: "Prompt",
          palette: true,
          run: clearHistory,
        },
      ],
    }))

    const offComposer = context.ui.slot({
      append: "prompt.footer",
      render(input) {
        const [marker, setMarker] = createSignal<BoxRenderable>()
        createEffect(() => {
          const key = input.sessionID ?? "home"
          const node = marker()
          if (!node) return
          composers.set(key, { marker: node, mode: () => input.mode })
          setRevision((value) => value + 1)
          onCleanup(() => {
            if (composers.get(key)?.marker !== node) return
            composers.delete(key)
            setRevision((value) => value + 1)
          })
        })
        return <box width={0} height={0} ref={setMarker} />
      },
    })

    return () => {
      disposed = true
      context.renderer.removeFrameCallback(beforeRender)
      disposeEffects()
      offStarted()
      offSucceeded()
      offDelivered()
      offComposer()
      ghost?.dispose()
      composers.clear()
      return saveUsage()
    }
  },
})
