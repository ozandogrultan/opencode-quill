import type { KeymapLayer } from "@opencode/plugin/tui/context"
import type { Options } from "./options"

type Suggestion = { visible(): boolean; accept(): boolean; acceptPhrase?(): boolean; dismiss(): boolean; canCycle(): boolean; cycle(direction: 1 | -1): boolean; summon(): boolean; pickerVisible(): boolean }

export function displayShortcut(shortcuts: readonly string[]): string | undefined {
  return shortcuts.map((key) => key.trim()).find((key) => key && !/[\u0000-\u001f\u007f-\u009f]/u.test(key))
}

export function completionLayer(options: Options, suggestion: () => Suggestion | undefined): KeymapLayer {
  const phrases = options.completePhrases || options.completePrompts
  const phraseKeys = phrases ? options.acceptKeys.filter((key) => key.toLowerCase() === "tab") : []
  const wordKeys = phraseKeys.length ? options.acceptKeys.filter((key) => key.toLowerCase() !== "tab") : options.acceptKeys
  return {
    mode: "base",
    priority: 2,
    commands: [
      {
        id: "quill.accept",
        title: "Accept word suggestion",
        bind: wordKeys.length ? wordKeys.join(",") : false,
        enabled: () => suggestion()?.visible() === true,
        run: () => suggestion()?.accept() ? undefined : false,
      },
      ...(phraseKeys.length ? [{
        id: "quill.acceptPhrase",
        title: "Accept phrase or prompt suggestion",
        bind: phraseKeys.join(","),
        enabled: () => suggestion()?.visible() === true,
        run: () => {
          const current = suggestion()
          return (current?.acceptPhrase ? current.acceptPhrase() : current?.accept()) ? undefined : false
        },
      }] : []),
      {
        id: "quill.dismiss",
        title: "Dismiss word suggestion",
        bind: options.dismissKeys.length ? options.dismissKeys.join(",") : false,
        enabled: () => suggestion()?.visible() === true,
        run: () => suggestion()?.dismiss() ? undefined : false,
      },
      ...([["next", 1, options.cycleNextKeys], ["previous", -1, options.cyclePreviousKeys]] as const).map(([name, direction, keys]) => ({
        id: `quill.${name}`,
        title: `${name === "next" ? "Next" : "Previous"} word suggestion`,
        bind: keys.join(",") || undefined,
        enabled: () => suggestion()?.canCycle() === true,
        run: () => suggestion()?.cycle(direction) ? undefined : false,
      })),
      {
        id: "quill.summon",
        title: "Summon word suggestions",
        bind: options.summonKeys.join(",") || undefined,
        run: () => suggestion()?.summon() ? undefined : false,
      },
      ...([["down", 1], ["up", -1]] as const).map(([bind, direction]) => ({
        bind,
        enabled: () => suggestion()?.pickerVisible() === true,
        run: () => {
          const current = suggestion()
          if (!current?.pickerVisible()) return false
          current.cycle(direction)
          return undefined
        },
      })),
    ],
  }
}
