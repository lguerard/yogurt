import type { VoiceTurn } from './run'
import type { VoicePrint } from './memory'

/**
 * The other side of a call told apart by voice (Settings → Tell voices apart on calls, off unless turned on).
 *
 * #323 stopped numbering calls because numbering their voices got people wrong: call audio is one mixed track that
 * went through the call app's codec, and one voice could come out as two (the same person as Speaker 1 and Speaker 2).
 * So on a call only voices that are surely someone are numbered: each needs CALL_MIN_MS of speech over CALL_MIN_LINES
 * lines (a room needs 8 s, floor.ts), two voices that still sound alike are one, and with fewer than two voices left
 * nobody is numbered at all (the lines stay Them, unless a remembered voice names them). A voice too small to be sure
 * of keeps its lines as Them rather than taking a number.
 */

/** a voice on a call is someone only with this much speech, over this many lines */
export const CALL_MIN_MS = 20_000
export const CALL_MIN_LINES = 3
/**
 * two voices of a call whose raw averages are at least this alike are one person. cluster.ts joins at 0.7 on any
 * recording; on synthetic Zoom-like call audio two different people of one call came out at 0.46 at most, so a call
 * joins sooner, where one person heard two ways is likelier than two people that alike.
 */
export const CALL_SAME = 0.6

const unit = (v: ArrayLike<number>): number[] => { let n = 0; for (let i = 0; i < v.length; i++) n += v[i] * v[i]; n = Math.sqrt(n) || 1; return Array.from(v, (x) => x / n) }
const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => { let s = 0; for (let i = 0; i < Math.min(a.length, b.length); i++) s += a[i] * b[i]; return s }

/**
 * The voices of a call that are sure enough to name: turns with unsure voices left out (their lines stay as they are),
 * alike voices joined, renumbered 0 = heard most; their prints by the new numbers; how many voices are left and how
 * many were set aside or joined (for main.log, counts only).
 */
export function sureCallVoices(turns: readonly VoiceTurn[], prints: readonly VoicePrint[] = [], o: { minMs?: number; minLines?: number; same?: number } = {}): { turns: VoiceTurn[]; voices: number; prints: Map<number, VoicePrint>; unsure: number; joined: number } {
  const minMs = o.minMs ?? CALL_MIN_MS, minLines = o.minLines ?? CALL_MIN_LINES, same = o.same ?? CALL_SAME
  const heard = new Map<number, { ms: number; lines: number }>()
  for (const t of turns) { const h = heard.get(t.voice) ?? { ms: 0, lines: 0 }; h.ms += t.endMs - t.startMs; h.lines++; heard.set(t.voice, h) }
  // alike voices are one: the smaller joins the bigger
  const parent = new Map([...heard.keys()].map((v) => [v, v]))
  const root = (v: number): number => (parent.get(v) === v ? v : root(parent.get(v)!))
  const byMs = [...heard.keys()].sort((a, b) => heard.get(b)!.ms - heard.get(a)!.ms)
  let joined = 0
  for (let i = 0; i < byMs.length; i++) for (let j = i + 1; j < byMs.length; j++) {
    const a = prints[byMs[i]], b = prints[byMs[j]]
    if (!a?.emb.length || !b?.emb.length || root(byMs[j]) !== byMs[j]) continue
    if (dot(unit(a.emb), unit(b.emb)) >= same) { parent.set(byMs[j], root(byMs[i])); joined++ }
  }
  const group = new Map<number, { ms: number; lines: number; sum: number[]; printMs: number }>()
  for (const [v, h] of heard) {
    const r = root(v), g = group.get(r) ?? { ms: 0, lines: 0, sum: [], printMs: 0 }
    g.ms += h.ms; g.lines += h.lines
    const p = prints[v]
    if (p?.emb.length) { const e = unit(p.emb); if (!g.sum.length) g.sum = new Array(e.length).fill(0); for (let i = 0; i < e.length; i++) g.sum[i] += e[i] * p.ms; g.printMs += p.ms }
    group.set(r, g)
  }
  const sure = [...group].filter(([, g]) => g.ms >= minMs && g.lines >= minLines).sort((a, b) => b[1].ms - a[1].ms)
  const number = new Map(sure.map(([r], i) => [r, i]))
  const out = turns.flatMap((t) => { const n = number.get(root(t.voice)); return n === undefined ? [] : [{ ...t, voice: n }] })
  const printsOut = new Map(sure.flatMap(([, g], i) => (g.sum.length ? [[i, { emb: unit(g.sum), ms: g.printMs }] as const] : [])))
  return { turns: out, voices: sure.length, prints: printsOut, unsure: group.size - sure.length, joined }
}
