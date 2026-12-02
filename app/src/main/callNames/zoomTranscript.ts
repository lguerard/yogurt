import type { ZoomTranscriptEntry } from './parse'

/**
 * Who said a line, from Zoom's own Transcript panel (read by parse.ts while it is open). Zoom writes each entry a few
 * seconds after it is said, stamped with its clock minute, under the speaker's name. A line of the other side gets the
 * name whose entries, written around the time of the line, say the same words: clearly more of them than anyone
 * else's. Short lines ("Yeah.") get a name only when one person wrote just that and nobody else said those words.
 * Anything else is no answer, and the call's other signals (attribute.ts) decide as before.
 */

/** an entry as kept for a meeting: when it could have been said (wall clock, the readings' clock) */
export type LoggedEntry = { name: string; text: string; minute: number; open: boolean; from: number; to: number }
/** an entry in meeting time, as the matching takes it */
export type TimedEntry = { name: string; text: string; fromMs: number; toMs: number }
export type SpokenLine = { startMs: number; endMs: number; text: string }

/** entries kept per meeting at most: about ten hours of talk. More are not kept (the matching only needs what is near a line) */
export const MAX_ENTRIES = 20_000
/** readings of the panel this close together see each entry appear when Zoom writes it */
const CONTINUOUS_MS = 5000
/** an entry seen while the panel is being read, stamped up to this long ago, was written just now */
const FRESH_MS = 2 * 60_000
/** an entry seen for the first time (the panel just opened, or scrolled): said within its minute, or a little after */
const MINUTE_MS = 60_000, LATE_MS = 30_000
/** stamped further back than this, or ahead of the clock by more than FRESH_MS: not this meeting's clock, dropped */
const OLDEST_MS = 6 * 3600_000

const norm = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim().toLocaleLowerCase()
/** sounds that say nothing about who it was, in either transcript */
const FILLERS = new Set(['uh', 'um', 'umm', 'uhm', 'er', 'erm', 'ah', 'eh', 'hm', 'hmm', 'mm', 'mhm', 'uh-huh'])
export const tokens = (text: string): string[] => text.normalize('NFKC').toLocaleLowerCase().replace(/['’`]/g, '')
  .split(/[^\p{L}\p{N}]+/u).filter((w) => w && !FILLERS.has(w))

/** the wall time of a clock minute (local time, as Zoom shows it), the one nearest `wall` */
export function clockAt(wall: number, minute: number): number {
  const day = new Date(wall)
  let best = NaN
  for (const shift of [-1, 0, 1]) {
    const d = new Date(day.getFullYear(), day.getMonth(), day.getDate() + shift, Math.floor(minute / 60), minute % 60).getTime()
    if (Number.isNaN(best) || Math.abs(d - wall) < Math.abs(best - wall)) best = d
  }
  return best
}

/** the start of a text that is still being written is kept when Zoom finishes or corrects its end */
const extends_ = (old: string, now: string) => {
  const a = tokens(old), b = tokens(now)
  const k = Math.ceil(a.length / 2)
  return k > 0 && b.length >= k && a.slice(0, k).every((w, i) => w === b[i])
}

/** One meeting's entries of Zoom's Transcript panel, each once, from the readings that show them */
export function zoomTranscriptLog() {
  const entries: LoggedEntry[] = []
  const byKey = new Map<string, LoggedEntry>()
  const keyOf = (e: { name: string; minute: number; text: string }) => `${norm(e.name)}|${e.minute}|${tokens(e.text).join(' ')}`
  let lastRead = -Infinity
  return {
    entries,
    /** a reading at wall time `t` showed these entries */
    add(t: number, read: ZoomTranscriptEntry[]) {
      const continuous = t - lastRead <= CONTINUOUS_MS
      lastRead = t
      for (const e of read) {
        const key = keyOf(e)
        const same = byKey.get(key)
        if (same) {
          if (same.open && !e.open) { same.open = false; same.to = Math.max(same.to, t) }
          continue
        }
        // the entry being spoken grew (or Zoom corrected its end): the same entry, now longer
        const grown = entries.slice(-50).reverse().find((x) => x.open && x.minute === e.minute && norm(x.name) === norm(e.name) && extends_(x.text, e.text))
        if (grown) {
          byKey.delete(keyOf(grown))
          grown.text = e.text; grown.open = !!e.open; grown.to = Math.max(grown.to, t)
          byKey.set(key, grown)
          continue
        }
        if (entries.length >= MAX_ENTRIES) continue
        const stamped = clockAt(t, e.minute)
        if (stamped - t > FRESH_MS || t - stamped > OLDEST_MS) continue
        // read as Zoom wrote it: said just now. Else (the panel just opened, a scroll): somewhere in its minute
        const [from, to] = continuous && t - stamped <= FRESH_MS ? [t, t] : [Math.min(stamped, t), Math.max(Math.min(stamped, t), Math.min(t, stamped + MINUTE_MS + LATE_MS))]
        const x: LoggedEntry = { name: e.name, text: e.text, minute: e.minute, open: !!e.open, from, to }
        entries.push(x); byKey.set(key, x)
      }
    },
    /** the entries in meeting time, meeting time 0 being `zero` on the wall clock */
    timed: (zero: number): TimedEntry[] => entries.map((e) => ({ name: e.name, text: e.text, fromMs: e.from - zero, toMs: e.to - zero })),
  }
}
export type ZoomTranscriptLog = ReturnType<typeof zoomTranscriptLog>

/** Zoom writes an entry this long before a line's start at the earliest (clocks a little apart) */
export const BEFORE_MS = 5000
/** and this long after its end at the latest (Zoom's transcript lags) */
export const AFTER_MS = 30_000
/** a name needs this score (the share of the line's words, and of its word pairs, in that person's entries) */
const ENOUGH = 0.5
/** and this much more than anyone else's */
const MARGIN = 0.25
/** a line shorter than this many words is matched only to an entry that is just those words */
const SHORT = 3

type Bag = Map<string, number>
const bag = (xs: string[]): Bag => { const m: Bag = new Map(); for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1); return m }
const pairs = (ws: string[]) => ws.slice(1).map((w, i) => `${ws[i]} ${w}`)
const shared = (a: Bag, b: Bag) => { let n = 0; for (const [k, v] of a) n += Math.min(v, b.get(k) ?? 0); return n }

/** how much of a line one person's entries say: its words and its word pairs found there, 0 to 1 */
function score(line: string[], words: Bag, wordPairs: Bag): number {
  const uni = shared(bag(line), words) / line.length
  if (line.length < 2) return uni
  return (uni + shared(bag(pairs(line)), wordPairs) / (line.length - 1)) / 2
}

/** each person's entries written around the line, people for whom `skip` holds left out */
function near(line: SpokenLine, entries: TimedEntry[], skip: (name: string) => boolean) {
  type Person = { name: string; words: Bag; pairs: Bag; entries: string[][] }
  const people = new Map<string, Person>()
  for (const e of entries) {
    if (e.toMs < line.startMs - BEFORE_MS || e.fromMs > line.endMs + AFTER_MS || skip(e.name)) continue
    const k = norm(e.name), ws = tokens(e.text)
    const p: Person = people.get(k) ?? { name: e.name, words: new Map(), pairs: new Map(), entries: [] }
    for (const w of ws) p.words.set(w, (p.words.get(w) ?? 0) + 1)
    for (const w of pairs(ws)) p.pairs.set(w, (p.pairs.get(w) ?? 0) + 1)
    p.entries.push(ws)
    people.set(k, p)
  }
  return [...people.values()]
}

/** whose entries say this line, with `margin` over anyone else's; null when nobody's clearly do */
function best(line: SpokenLine, entries: TimedEntry[], skip: (name: string) => boolean, enough = ENOUGH): string | null {
  const ws = tokens(line.text)
  if (!ws.length) return null
  const scored = near(line, entries, skip).map((p) => ({ ...p, score: score(ws, p.words, p.pairs) })).sort((a, b) => b.score - a.score)
  const [top, next] = scored
  if (!top) return null
  if (ws.length < SHORT) {
    // "Yeah.": only when one person wrote just that, and nobody else near said those words at all
    const exact = top.entries.some((e) => e.length <= ws.length + 2 && ws.every((w) => e.includes(w)))
    return exact && top.score === 1 && (!next || next.score === 0) ? top.name : null
  }
  return top.score >= enough && (!next || next.score <= top.score - MARGIN) ? top.name : null
}

const isMine = (mine: string[]) => { const set = new Set(mine.filter(Boolean).map(norm)); return (name: string) => set.has(norm(name)) }

/** The name Zoom's transcript gives a line of the other side, or null. `mine`: the person's own names, never the other side */
export function transcriptName(line: SpokenLine, entries: TimedEntry[], mine: string[] = []): string | null {
  return entries.length ? best(line, entries, isMine(mine)) : null
}

/**
 * The person's own name in Zoom, told from their own lines (the mic): the name whose entries say most of them, when
 * three or more do and they are at least three quarters of the lines matched. None when it can't be told.
 */
export function myZoomName(mine: SpokenLine[], entries: TimedEntry[]): string | null {
  if (!entries.length) return null
  const counts = new Map<string, { name: string; n: number }>()
  for (const line of mine) {
    if (tokens(line.text).length < SHORT) continue
    const name = best(line, entries, () => false, 0.6)
    if (!name) continue
    const c = counts.get(norm(name)) ?? { name, n: 0 }
    c.n++; counts.set(norm(name), c)
  }
  const all = [...counts.values()].sort((a, b) => b.n - a.n)
  const total = all.reduce((n, c) => n + c.n, 0)
  return all[0] && all[0].n >= 3 && all[0].n >= 0.75 * total ? all[0].name : null
}
