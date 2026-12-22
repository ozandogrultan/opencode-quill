import { completionQuery, hasHiddenText, hasVisibleText } from "./prose"
import type { Prediction, WordPredictor } from "./predictor"

const WORD = /^[\p{L}\p{N}]+(?:'[\p{L}\p{N}]+)*$/u
const EXTRA_WORDS = 2
const MIN_CONFIDENCE = 0.85
const MIN_SUPPORT = 3

function shouting(draft: string): boolean {
  const tokens = draft.match(/[\p{L}\p{N}'’_-]+/gu) ?? []
  const capital = (token = "") => token !== token.toLowerCase() && token === token.toUpperCase()
  return capital(tokens.at(-1)) && capital(tokens.findLast((token) => [...token].length > 1 || !capital(token)))
}

export function phraseTail(predictor: WordPredictor, draft: string, prediction: Prediction): string {
  if (!predictor.grammar.prose || prediction.replace || prediction.confidence < 0.7 || !WORD.test(prediction.word) || !/[\p{L}\p{N} \t]$/u.test(draft) || shouting(draft)) return ""
  let text = draft + prediction.suffix
  let previous = prediction.word
  const used = new Set([prediction.word])
  let tail = ""
  for (let count = 0; count < EXTRA_WORDS; count++) {
    const probe = text + " "
    const query = completionQuery(probe, probe.length, [], false, predictor.grammar)
    if (!query?.next) break
    const next = predictor.candidates(query, 1, false, false)[0]
    if (!next || next.replace || next.confidence < MIN_CONFIDENCE || used.has(next.word) || !WORD.test(next.suffix) ||
      hasHiddenText(next.suffix) || hasHiddenText(next.word) || !hasVisibleText(next.suffix) || predictor.support(previous, next.word) < MIN_SUPPORT) break
    used.add(next.word)
    previous = next.word
    tail += " " + next.suffix
    text = probe + next.suffix
  }
  return tail
}
