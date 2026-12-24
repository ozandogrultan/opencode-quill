import { RGBA, TextAttributes, type CliRenderer, type OptimizedBuffer, type Renderable, type TextareaRenderable } from "@opentui/core"
import { completionQuery, hasHiddenText, hasVisibleText, type TextRange } from "./prose"
import type { Prediction, WordPredictor } from "./predictor"
import { phraseTail } from "./phrase"
import type { Usage, UsageKind } from "./usage"

export type Composer = {
  editor: TextareaRenderable
  normal: boolean
  focused: unknown
  mode: string
  shell?: boolean
  selected: boolean
  enabled: boolean
}


type Alternatives = {
  summon?: string
  cycle: boolean
  accept?: string
  dismiss?: string
  colors: {
    text: RGBA
    muted: RGBA
    background: RGBA
  }
}

type CandidateMemo = {
  counted?: Map<UsageKind, Set<Prediction>>
  text: string
  offset: number
  marks: string
  revision: number
  predictor: WordPredictor
  predictions: Prediction[]
  index: number
  summoned: boolean
  prefix: string
  picker: boolean
  edge?: boolean
  tail?: string
  prompt?: Prediction
}

type PaintedSuggestion = {
  memo: CandidateMemo
  prediction: Prediction
  tail: string
  kind: UsageKind
  geometry: string
  picker?: { drawn: boolean }
}

const graphemes = new Intl.Segmenter()

export function dimGhostColor(muted: RGBA): RGBA {
  return RGBA.fromValues(muted.r, muted.g, muted.b, muted.a * 0.55)
}

export function opaqueBackground(backgrounds: readonly RGBA[], text: RGBA): RGBA {
  const solid = backgrounds.find((color) => color.a >= 1)
  if (solid) return solid
  const light = 0.2126 * text.r + 0.7152 * text.g + 0.0722 * text.b < 0.5
  const base = light ? 0.96 : 0.09
  const translucent = backgrounds.find((color) => color.a > 0)
  const alpha = translucent?.a ?? 0
  const mix = (channel: number | undefined) => (channel ?? base) * alpha + base * (1 - alpha)
  return RGBA.fromValues(mix(translucent?.r), mix(translucent?.g), mix(translucent?.b), 1)
}

export function eligibleComposer(view: Composer, text?: string): boolean {
  const editor = view.editor
  return view.enabled && view.normal && view.mode === "base" && !view.selected &&
    editor === view.focused && editor.focused && editor.visible && !editor.isDestroyed &&
    !!editor.parent && !editor.parent.isDestroyed && !editor.hasSelection() &&
    !editor.traits.capture?.includes("navigate") &&
    (text ?? editor.plainText).trim().length > 0
}

export function findComposer(marker: Renderable | undefined, isEditor: (node: Renderable) => node is TextareaRenderable): TextareaRenderable | undefined {
  if (!marker || marker.isDestroyed) return
  const editors = (node: Renderable): TextareaRenderable[] => isEditor(node) ? [node] : node.getChildren().flatMap((child) => editors(child as Renderable))
  for (let node = marker.parent; node?.parent; node = node.parent) {
    if (node.isDestroyed) return
    const found = editors(node)
    if (found.length > 1) return
    if (found.length === 1) {
      const editor = found[0]
      return typeof (editor as unknown as { getClipboardText?: unknown }).getClipboardText === "function" ? editor : undefined
    }
  }
}

export class ComposerGhost {
  private shown: PaintedSuggestion | undefined
  private dismissed: { text: string; offset: number } | undefined
  private declined: string | undefined
  private memo: CandidateMemo | undefined
  private offsetCache: { text: string; native: number; value: number } | undefined
  private disposed = false
  private readonly draw: (buffer: OptimizedBuffer, delta: number) => void

  constructor(
    readonly editor: TextareaRenderable,
    private readonly predictor: WordPredictor,
    private readonly view: () => Composer,
    private readonly color: () => RGBA,
    private readonly renderer: CliRenderer,
    private readonly completeAtLineEnd = false,
    private readonly shellPredictor?: WordPredictor,
    private readonly alternatives?: () => Alternatives,
    private readonly usage?: (kind: UsageKind) => Usage | undefined,
    private readonly completePhrases = false,
    private readonly completePrompt?: (draft: string) => string | undefined,
  ) {
    this.draw = (buffer) => { if (!this.disposed) this.paint(buffer) }
    renderer.addPostProcessFn(this.draw)
  }

  private active(): WordPredictor {
    return this.shellPredictor && this.view().shell ? this.shellPredictor : this.predictor
  }

  private offset(text: string): number {
    const native = this.editor.cursorOffset
    if (this.offsetCache?.text === text && this.offsetCache.native === native) return this.offsetCache.value
    const value = this.editor.editBuffer.getTextRange(0, native).length
    this.offsetCache = { text, native, value }
    return value
  }

  private protectedRanges(marks = this.editor.extmarks.getAll()): TextRange[] {
    return marks.map((mark) => [
      this.editor.editBuffer.getTextRange(0, mark.start).length,
      this.editor.editBuffer.getTextRange(0, mark.end).length,
    ])
  }

  private marksKey(marks = this.editor.extmarks.getAll()): string {
    return marks.map((mark) => `${mark.id}:${mark.start}:${mark.end}:${mark.virtual}:${mark.typeId}:${mark.styleId}:${mark.priority}`).join()
  }

  private selections(memo: CandidateMemo): Prediction[] {
    return memo.prompt ? [memo.prompt, ...memo.predictions] : memo.predictions
  }

  private current(memo: CandidateMemo): Prediction | undefined {
    const choices = this.selections(memo)
    const chosen = choices[memo.index]
    if (!chosen) return memo.predictions[0]
    if (!memo.picker && !memo.summoned && chosen === memo.prompt && !this.fits(chosen)) return memo.predictions[0]
    return chosen
  }

  private columnsLeft(): number | undefined {
    const cursor = this.editor.visualCursor
    const x = this.editor.screenX + cursor.visualCol
    const y = this.editor.screenY + cursor.visualRow
    if (x < 0 || y < 0 || y >= this.renderer.height || cursor.visualRow < 0 || cursor.visualRow >= this.editor.height) return
    return Math.min(this.editor.width - cursor.visualCol, this.renderer.width - x)
  }

  private room(): number {
    return Math.max(0, this.columnsLeft() ?? 0)
  }

  private atEdge(): boolean {
    return this.columnsLeft() === 0
  }

  private clippable(memo: CandidateMemo, prediction: Prediction): boolean {
    return !!memo.prefix && prediction !== memo.prompt && !prediction.replace && !/\s/.test(prediction.suffix) &&
      this.editor.editBuffer.measureText(prediction.suffix) > 0 && hasVisibleText(prediction.suffix) && !hasHiddenText(prediction.suffix)
  }

  private selectable(memo: CandidateMemo, prediction: Prediction): boolean {
    if (this.fits(prediction)) return true
    return (this.room() > 0 || (memo.picker && this.atEdge())) && this.clippable(memo, prediction)
  }

  private available(memo: CandidateMemo): Prediction[] {
    const choices = this.selections(memo).filter((candidate) => this.selectable(memo, candidate))
    const edge = this.atEdge()
    const listed = choices.filter((candidate) => candidate === memo.prompt || this.pickerLayout(memo, [candidate]))
    if (edge) listed.splice(Math.max(0, this.editor.screenY - 2))
    return listed.length > (edge ? 0 : 1) && this.pickerLayout(memo, listed) ? listed : choices
  }

  private clip(text: string, room: number): string {
    const measure = (value: string) => this.editor.editBuffer.measureText(value)
    if (measure(text) <= room) return text
    let clipped = ""
    for (const { segment } of graphemes.segment(text)) {
      if (measure(clipped + segment) > room - 1) break
      clipped += segment
    }
    return `${clipped}…`
  }

  private fits(prediction: Prediction): boolean {
    const room = this.room()
    const width = this.editor.editBuffer.measureText(prediction.replace ? ` → ${prediction.suffix}` : prediction.suffix)
    const visible = this.editor.editBuffer.measureText(prediction.suffix.replace(/[ \t]+/g, ""))
    return room > 0 && width > 0 && visible > 0 && hasVisibleText(prediction.suffix) && !hasHiddenText(prediction.suffix) && width <= room
  }

  private phrase(memo: CandidateMemo, prediction: Prediction): string {
    if (!this.completePhrases || memo.picker || memo.summoned || memo.index !== 0 || prediction !== memo.predictions[0] || prediction.replace ||
      memo.marks !== "" || memo.offset !== memo.text.length || memo.predictor !== this.predictor || this.view().shell) return ""
    const raw = memo.tail ??= phraseTail(memo.predictor, memo.text, prediction)
    if (!raw) return ""
    const room = this.room()
    const pieces = raw.match(/ [^ ]+/g) ?? []
    while (pieces.length && this.editor.editBuffer.measureText(prediction.suffix + pieces.join("")) > room) pieces.pop()
    return pieces.join("")
  }

  private countShown(memo: CandidateMemo, prediction: Prediction, kind: UsageKind): void {
    const usage = this.usage?.(kind)
    if (!usage) return
    const counted = memo.counted ??= new Map()
    const seen = counted.get(kind) ?? new Set<Prediction>()
    if (seen.has(prediction)) return
    seen.add(prediction)
    counted.set(kind, seen)
    usage.shown++
  }

  private kind(memo: CandidateMemo, prediction: Prediction, tail: string): UsageKind {
    if (prediction === memo.prompt) return "prompt"
    if (!memo.predictor.grammar.prose) return "shell"
    if (prediction.replace) return prediction.word.startsWith(memo.predictor.grammar.normalize(memo.prefix)) ? "completion" : "typo"
    if (tail) return "phrase"
    return memo.prefix ? "completion" : "next"
  }

  invalidate(): void {
    this.memo = undefined
    this.offsetCache = undefined
    this.shown = undefined
    if (!this.editor.isDestroyed) this.editor.requestRender()
  }

  private prediction(text: string, offset: number): Prediction | undefined {
    if (this.dismissed && (this.dismissed.text !== text || this.dismissed.offset !== offset)) this.dismissed = undefined
    if (this.declined && !text.startsWith(this.declined)) this.declined = undefined
    if (this.dismissed || !eligibleComposer(this.view(), text)) return
    const marks = this.editor.extmarks.getAll()
    const signature = this.marksKey(marks)
    const predictor = this.active()
    const revision = predictor.modelRevision
    if (this.memo?.text === text && this.memo.offset === offset && this.memo.marks === signature && this.memo.revision === revision && this.memo.predictor === predictor) return this.current(this.memo)
    const query = completionQuery(text, offset, this.protectedRanges(marks), this.completeAtLineEnd, predictor.grammar)
    const allowReplacement = marks.length === 0 && offset === text.length
    const predictions = query ? predictor.candidates(query, undefined, false, allowReplacement) : []
    if (!allowReplacement && predictions[0]?.replace) predictions.length = 0
    else if (!allowReplacement) predictions.splice(0, predictions.length, ...predictions.filter((prediction) => !prediction.replace))
    const last = this.shown
    if (query && !query.next && offset === text.length && last && last.memo === this.memo && last.memo.offset === last.memo.text.length && last.memo.index === 0 && !last.memo.summoned && last.memo.revision === revision && last.memo.predictor === predictor && last.memo.marks === signature && !last.prediction.replace && last.prediction !== last.memo.prompt && text.startsWith(last.memo.text)) {
      const typed = text.slice(last.memo.text.length)
      if (typed && last.prediction.suffix.startsWith(typed) && typed.length < last.prediction.suffix.length) {
        const sticky = { ...last.prediction, suffix: last.prediction.suffix.slice(typed.length) }
        predictions.splice(0, predictions.length, sticky, ...predictions.filter((prediction) => prediction.word !== sticky.word))
      }
    }
    const rest = !this.declined && allowReplacement && predictor.grammar.prose && query ? this.completePrompt?.(text) : undefined
    this.memo = { text, offset, marks: signature, revision, predictor, predictions, index: 0, summoned: false, prefix: query?.prefix ?? "", picker: false, prompt: rest ? { suffix: rest, word: "", confidence: 1 } : undefined }
    return this.current(this.memo)
  }

  private geometry(): string {
    const { visualCol, visualRow } = this.editor.visualCursor
    return [this.renderer.width, this.renderer.height, this.editor.screenX, this.editor.screenY,
      this.editor.width, visualCol, visualRow].join(":")
  }

  private pickerLayout(memo: CandidateMemo, choices: Prediction[]): { terms: string[]; termWidth: number; left: number; right: number } | undefined {
    const measure = (text: string) => this.editor.editBuffer.measureText(text)
    if (this.editor.visualCursor.visualCol < measure(memo.prefix) || this.editor.screenY < choices.length + 2) return
    const terms = choices.map((candidate) => candidate === memo.prompt ? memo.text + candidate.suffix : candidate.replace ? candidate.suffix : memo.prefix + candidate.suffix)
    const termWidth = Math.max(...terms.map(measure)) + 6
    const left = Math.max(0, this.editor.screenX)
    const right = Math.min(this.renderer.width, this.editor.screenX + this.editor.width)
    return termWidth > Math.min(48, right - left) ? undefined : { terms, termWidth, left, right }
  }

  private paintPicker(buffer: OptimizedBuffer, x: number, y: number, fitting: Prediction[], prediction: Prediction, options: Alternatives): boolean {
    const memo = this.memo!
    const layout = this.pickerLayout(memo, fitting)
    if (!layout) return false
    const { terms, termWidth, left, right } = layout
    const measure = (text: string) => this.editor.editBuffer.measureText(text)
    const prefixWidth = measure(memo.prefix)
    const anchor = this.editor.screenY
    const start = Math.max(left, Math.min(x - prefixWidth - 4, right - termWidth))
    const move = fitting.length > 1 ? "↑/↓ move" : ""
    const accept = options.accept && `${options.accept} accept`
    const fullHelp = [move, accept, options.dismiss && `${options.dismiss} close`].filter(Boolean).join(" · ")
    const help = anchor > fitting.length + 2
      ? [fullHelp, move || accept || ""].find((label) => measure(label) + 4 <= Math.min(48, right - start))
      : undefined
    const width = Math.max(termWidth, help ? measure(help) + 4 : 0)
    const height = fitting.length + Number(!!help) + 2
    const top = anchor - height
    const opaque = ({ r, g, b }: RGBA) => RGBA.fromValues(r, g, b, 1)
    const text = opaque(options.colors.text)
    const muted = opaque(options.colors.muted)
    const background = opaque(options.colors.background)
    buffer.pushScissorRect(start, top, width, height)
    try {
      buffer.drawBox({ x: start, y: top, width, height, border: true, borderStyle: "single", borderColor: muted, backgroundColor: background, shouldFill: true })
      terms.forEach((term, index) => {
        const selected = fitting[index] === prediction
        const label = ` ${selected ? "› " : "  "}${term}`
        const row = label + " ".repeat(width - 2 - measure(label))
        buffer.drawText(row, start + 1, top + index + 1,
          selected ? background : text, selected ? text : background, selected ? TextAttributes.BOLD : undefined)
      })
      if (help) buffer.drawText(help, start + 2, anchor - 2, muted, background)
    } finally {
      buffer.popScissorRect()
    }
    return true
  }

  private paint(buffer: OptimizedBuffer): void {
    if (this.editor.isDestroyed) {
      this.shown = undefined
      return
    }
    const text = this.editor.plainText
    const offset = this.offset(text)
    let prediction = this.prediction(text, offset)
    if (!prediction) {
      if (this.memo?.picker && this.memo.edge) this.memo = undefined
      else if (this.memo) this.memo.picker = false
      this.shown = undefined
      return
    }
    const cursor = this.editor.visualCursor
    const room = this.room()
    const memo = this.memo!
    if (!memo.picker && !this.selectable(memo, prediction)) {
      this.shown = undefined
      return
    }
    const edge = this.atEdge()
    memo.edge = edge
    const x = this.editor.screenX + cursor.visualCol
    const y = this.editor.screenY + cursor.visualRow
    const choices = this.selections(memo)
    const fitting = choices.length > 1 || memo.picker ? this.available(memo) : []
    if (memo.picker && !fitting.length) {
      if (edge) this.memo = undefined
      this.shown = undefined
      return
    }
    if (memo.picker && !fitting.includes(prediction)) {
      prediction = fitting[0]
      memo.index = choices.indexOf(prediction)
    }
    const tail = this.phrase(memo, prediction)
    const options = fitting.length > 1 || edge ? this.alternatives?.() : undefined
    const attempted = memo.picker && (fitting.length > 1 || edge)
    const picker = !!options && attempted && this.paintPicker(buffer, x, y, fitting, prediction, options)
    if (edge && !picker) {
      this.memo = undefined
      this.shown = undefined
      return
    }
    if (!edge) {
      const ghost = this.clip((prediction.replace ? ` → ${prediction.suffix}` : prediction.suffix) + tail, room)
      buffer.pushScissorRect(x, y, room, 1)
      try {
        const color = this.color()
        buffer.drawText(ghost, x, y, color, this.editor.backgroundColor)
        if (options && !picker && fitting.includes(prediction) && (options.summon || options.cycle || memo.picker)) {
          const counter = `  ${fitting.indexOf(prediction) + 1}/${fitting.length}`
          const width = this.editor.editBuffer.measureText(ghost)
          if (width + this.editor.editBuffer.measureText(counter) <= room) {
            buffer.drawText(counter, x + width, y, dimGhostColor(color), this.editor.backgroundColor)
          }
        }
      } finally {
        buffer.popScissorRect()
      }
    }
    const kind = this.kind(memo, prediction, tail)
    this.countShown(memo, prediction, kind)
    this.shown = { memo, prediction, tail, kind, geometry: this.geometry(), picker: attempted ? { drawn: picker } : undefined }
  }

  accept(): boolean {
    return this.take(false)
  }

  acceptPhrase(): boolean {
    return this.take(true)
  }

  private take(phrase: boolean): boolean {
    const shown = this.shown
    if (!shown || !this.visible()) return false
    const { memo } = shown
    const prediction = this.current(memo)
    if (!prediction) return false
    if (prediction !== shown.prediction && (!this.pickerVisible() || !this.selectable(memo, prediction))) {
      this.editor.requestRender()
      return true
    }
    const marks = this.editor.extmarks.getAll()
    const prompt = prediction === memo.prompt
    if (prompt && this.completePrompt?.(memo.text) !== prediction.suffix) return false
    if (!prompt && !completionQuery(memo.text, memo.offset, this.protectedRanges(marks), this.completeAtLineEnd, memo.predictor.grammar)) return false
    if ((marks.length || memo.offset !== memo.text.length) && prediction.replace) return false
    const tail = phrase && prediction === shown.prediction && shown.tail && this.phrase(memo, prediction) === shown.tail ? shown.tail : ""
    const chunk = prompt && !phrase ? /^\s*\S+/.exec(prediction.suffix)?.[0] ?? "" : ""
    if (prompt && (!hasVisibleText(prediction.suffix) || hasHiddenText(prediction.suffix))) return false
    if (prompt && !phrase && (!hasVisibleText(chunk) || hasHiddenText(chunk) || this.editor.editBuffer.measureText(chunk.trim()) <= 0)) return false
    const inserted = prompt && !phrase ? chunk : prediction.suffix + tail
    memo.picker = false
    this.shown = undefined
    let net = [...inserted].length
    if (prediction.replace) {
      net -= [...memo.text.slice(memo.text.length - prediction.replace)].length
      this.editor.replaceText(memo.text.slice(0, memo.text.length - prediction.replace) + inserted)
      this.editor.gotoBufferEnd()
    } else {
      this.editor.insertText(inserted)
    }
    const kind = prediction === shown.prediction ? shown.kind : this.kind(memo, prediction, "")
    this.countShown(memo, prediction, kind)
    const usage = this.usage?.(kind)
    if (usage) {
      usage.accepted++
      usage.saved += Math.max(0, net - 1)
    }
    this.editor.requestRender()
    return true
  }

  dismiss(): boolean {
    if (!this.visible()) return false
    const { memo, kind } = this.shown!
    if (!this.pickerVisible()) {
      if (kind === "prompt") this.declined = memo.text
      this.dismissed = { text: memo.text, offset: memo.offset }
      const usage = this.usage?.(kind)
      if (usage) usage.dismissed++
    }
    memo.picker = false
    if (this.atEdge()) this.memo = undefined
    this.shown = undefined
    this.editor.requestRender()
    return true
  }

  visible(): boolean {
    const shown = this.shown
    if (this.disposed || !shown || shown.memo !== this.memo || !eligibleComposer(this.view())) return false
    const { memo, prediction } = shown
    return shown.geometry === this.geometry() && this.editor.plainText === memo.text && this.offset(memo.text) === memo.offset &&
      this.marksKey() === memo.marks && this.active() === memo.predictor && memo.predictor.modelRevision === memo.revision && this.selectable(memo, prediction)
  }

  canCycle(): boolean {
    if (!this.visible()) return false
    const memo = this.memo!
    const shown = this.current(memo)
    return this.available(memo).some((candidate) => candidate !== shown)
  }

  pickerVisible(): boolean {
    return this.shown?.picker?.drawn === true && this.visible()
  }

  summon(): boolean {
    if (this.pickerVisible() && !this.canCycle()) return true
    if (this.canCycle()) {
      if (this.shown!.picker) return this.cycle(1)
      const memo = this.memo!
      const index = this.shown ? this.selections(memo).indexOf(this.shown.prediction) : -1
      memo.index = index >= 0 ? index : 0
      memo.picker = true
      this.editor.requestRender()
      return true
    }
    if (this.disposed || !eligibleComposer(this.view())) return false
    const text = this.editor.plainText
    const offset = this.offset(text)
    const automatic = this.prediction(text, offset)
    const inline = automatic && !this.atEdge() && this.selectable(this.memo!, automatic) ? automatic : undefined
    if (inline) {
      const memo = this.memo!
      if (this.selections(memo).some((candidate) => candidate !== inline && this.selectable(memo, candidate))) {
        memo.picker = true
        this.editor.requestRender()
        return true
      }
      if (this.fits(inline)) return false
    }
    const predictor = this.active()
    const marks = this.editor.extmarks.getAll()
    const query = completionQuery(text, offset, this.protectedRanges(marks), this.completeAtLineEnd, predictor.grammar)
    if (!query) return false
    const allowReplacement = marks.length === 0 && offset === text.length
    const edge = this.atEdge()
    const memo: CandidateMemo = { text, offset, marks: this.marksKey(), revision: predictor.modelRevision, predictor, predictions: [], index: 0, summoned: true, prefix: query.prefix, picker: edge, edge }
    memo.predictions = predictor.candidates(query, 5, true, allowReplacement).filter((prediction) =>
      (allowReplacement || !prediction.replace) && this.selectable(memo, prediction))
    if (inline && memo.predictions.length < 2) return false
    if (inline) memo.index = Math.max(0, memo.predictions.findIndex((candidate) => candidate.word === inline.word))
    if (!memo.predictions.length || (edge && (!this.alternatives || !this.pickerLayout(memo, this.available(memo))))) return false
    memo.picker = edge || memo.predictions.length > 1
    this.dismissed = undefined
    this.memo = memo
    this.editor.requestRender()
    return true
  }

  cycle(direction: 1 | -1): boolean {
    if (!this.canCycle()) return false
    const memo = this.memo!
    const choices = this.selections(memo)
    const shown = choices.indexOf(this.current(memo) ?? choices[0])
    const fitting = this.available(memo).map((candidate) => choices.indexOf(candidate))
    if (fitting.length < 2) return false
    const position = fitting.indexOf(shown)
    memo.index = position < 0
      ? (direction > 0 ? fitting[0] : fitting[fitting.length - 1])
      : fitting[(position + direction + fitting.length) % fitting.length]
    memo.picker = true
    this.editor.requestRender()
    return true
  }

  dispose(): void {
    this.disposed = true
    this.shown = undefined
    if (!this.renderer.isDestroyed) this.renderer.removePostProcessFn(this.draw)
    if (this.editor.isDestroyed) return
    this.editor.requestRender()
  }
}
