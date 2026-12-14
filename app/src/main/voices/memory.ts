import { readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Remembered voices (Settings → Remember voices, off unless turned on). When the person names a speaker, or the call
 * app names someone and their voice agrees with it clearly enough, what that voice sounds like is kept on this
 * computer: the average of its windows (the same TitaNet embeddings the pass already works out, no other model), a
 * few meetings' worth at most. A later meeting's voices are held against them, and one that is clearly a remembered
 * voice, and clearly not another, takes its name. Anything unsure stays a number.
 *
 * Kept in the profile beside the meetings, never sent anywhere, and never written to main.log (counts only). Forgetting
 * a voice removes it from the file; forgetting every voice also removes what each meeting kept for naming its voices
 * later (meetingPrints).
 */

/** what one voice sounded like in one meeting: the unit average of its raw windows (not centred on the meeting), and how much it spoke */
export type VoicePrint = { emb: number[]; ms: number }
type Sample = VoicePrint & { at: number }
export type Remembered = { name: string; samples: Sample[] }

/**
 * A voice takes a remembered name when its likeness to that voice is at least this (cosine of the raw averages). Set
 * on synthetic meetings of 3 voices each, clean and through a Zoom-like channel (telephone band, Opus at 12 kbit/s, a
 * compressor, noise): the same voice in another meeting came out at 0.76 to 0.87 when one was clean and one a call
 * (0.98 when both were alike), different voices at 0.46 at most. Real voices vary more than synthetic ones, so an
 * unsure voice stays a number rather than taking a name.
 */
export const MATCH = 0.7
/** and this much more like it than like any other remembered voice */
export const MARGIN = 0.1
/** a voice that spoke less than this in a meeting is not held against the remembered ones, nor remembered from */
export const PRINT_MIN_MS = 10_000
/** each voice keeps at most this many meetings' worth, the newest */
export const MAX_SAMPLES = 5

const unit = (v: ArrayLike<number>): number[] => { let n = 0; for (let i = 0; i < v.length; i++) n += v[i] * v[i]; n = Math.sqrt(n) || 1; return Array.from(v, (x) => x / n) }
const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => { let s = 0; for (let i = 0; i < Math.min(a.length, b.length); i++) s += a[i] * b[i]; return s }
/** a remembered voice's likeness: the average of its samples, weighted by how much each spoke */
export function fingerprint(samples: VoicePrint[]): number[] {
  const dim = samples[0]?.emb.length ?? 0, sum = new Array<number>(dim).fill(0)
  for (const s of samples) { const e = unit(s.emb), w = Math.min(s.ms, 120_000); for (let i = 0; i < dim; i++) sum[i] += e[i] * w }
  return unit(sum)
}
/** rounded: five decimals are more than the model's own precision, and the file stays small */
const compact = (emb: ArrayLike<number>) => unit(emb).map((x) => Math.round(x * 1e5) / 1e5)
const sameName = (a: string, b: string) => a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase()

/**
 * Which voices of a meeting are remembered voices: voice → name. Each voice takes the remembered voice it is most like
 * when that likeness is at least MATCH and MARGIN above the next remembered voice; a name two voices would take goes
 * to neither unless one is MARGIN surer than the other. Voices with too little speech, or with no print, are not held.
 */
export function matchVoices(prints: ReadonlyMap<number, VoicePrint>, remembered: readonly Remembered[], o: { match?: number; margin?: number; minMs?: number; skip?: (name: string) => boolean } = {}): Map<number, string> {
  const match = o.match ?? MATCH, margin = o.margin ?? MARGIN, minMs = o.minMs ?? PRINT_MIN_MS
  const known = remembered.filter((r) => r.samples.length && !o.skip?.(r.name)).map((r) => ({ name: r.name, emb: fingerprint(r.samples) }))
  const picks = new Map<number, { name: string; score: number }>()
  if (!known.length) return new Map()
  for (const [voice, p] of prints) {
    if (p.ms < minMs || !p.emb.length) continue
    const e = unit(p.emb)
    const scores = known.map((k) => ({ name: k.name, score: dot(e, k.emb) })).sort((a, b) => b.score - a.score)
    const [best, next] = scores
    if (best.score >= match && best.score - (next?.score ?? -1) >= margin) picks.set(voice, best)
  }
  const out = new Map<number, string>()
  for (const [voice, pick] of picks) {
    const rivals = [...picks].filter(([v, p]) => v !== voice && p.name === pick.name)
    if (rivals.every(([, p]) => pick.score - p.score >= margin)) out.set(voice, pick.name)
  }
  return out
}

/** The remembered voices, in a file in the profile (voices-remembered.json) */
export function voiceMemory(file: string, o: { now?: () => number; log?: (msg: string) => void } = {}) {
  const now = o.now ?? Date.now
  const log = o.log ?? ((s: string) => console.info(s))
  let voices: Remembered[] = []
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { voices?: unknown }
    if (Array.isArray(raw.voices)) voices = raw.voices.flatMap((v: unknown) => {
      const r = v as Partial<Remembered>
      if (typeof r?.name !== 'string' || !r.name.trim() || !Array.isArray(r.samples)) return []
      const samples = r.samples.filter((s): s is Sample => !!s && Array.isArray(s.emb) && s.emb.every((x) => typeof x === 'number') && typeof s.ms === 'number')
      return samples.length ? [{ name: r.name, samples: samples.map((s) => ({ emb: s.emb, ms: s.ms, at: typeof s.at === 'number' ? s.at : 0 })) }] : []
    })
  } catch { /* none remembered yet */ }
  const save = () => {
    // write-then-rename, so a crash never leaves half a file
    try {
      if (!voices.length) { rmSync(file, { force: true }); return }
      writeFileSync(file + '.tmp', JSON.stringify({ version: 1, voices }), { mode: 0o600 }); renameSync(file + '.tmp', file)
    } catch (e) { console.warn('voices: could not save the remembered voices', e) }
  }
  return {
    /** names and how many meetings each was heard in, for Settings */
    list: (): Array<{ name: string; meetings: number; updatedAt: number }> => voices.map((v) => ({ name: v.name, meetings: v.samples.length, updatedAt: Math.max(...v.samples.map((s) => s.at)) })).sort((a, b) => a.name.localeCompare(b.name)),
    all: (): readonly Remembered[] => voices,
    size: () => voices.length,
    /** what a named voice sounded like is kept under that name (a few meetings at most, the newest) */
    remember(name: string, print: VoicePrint): boolean {
      if (!name.trim() || print.ms < PRINT_MIN_MS || !print.emb.length) return false
      const sample = { emb: compact(print.emb), ms: Math.round(print.ms), at: now() }
      const v = voices.find((x) => sameName(x.name, name))
      if (v) v.samples = [...v.samples, sample].slice(-MAX_SAMPLES)
      else voices.push({ name: name.trim(), samples: [sample] })
      save()
      // counts only: main.log is pasted into public issues
      log(`voices: a voice was remembered (${voices.length} remembered)`)
      return true
    },
    forget(name: string): boolean {
      const before = voices.length
      voices = voices.filter((v) => !sameName(v.name, name))
      if (voices.length === before) return false
      save()
      log(`voices: a remembered voice was forgotten (${voices.length} remembered)`)
      return true
    },
    forgetAll() {
      voices = []
      save()
      log('voices: every remembered voice was forgotten')
    },
  }
}
export type VoiceMemory = ReturnType<typeof voiceMemory>

/**
 * What each voice of one meeting sounded like, under the name it has in that meeting (Speaker 2, or a name), kept in
 * the meeting's folder while Remember voices is on: naming a speaker later, after the recording is gone, can then
 * remember their voice. Only numbers, never audio.
 */
export const PRINTS_FILE = 'voices.prints.json'
export function readMeetingPrints(dir: string): Map<string, VoicePrint> {
  try {
    const raw = JSON.parse(readFileSync(join(dir, PRINTS_FILE), 'utf8')) as { voices?: Array<{ name?: unknown; emb?: unknown; ms?: unknown }> }
    return new Map((raw.voices ?? []).flatMap((v) => (typeof v.name === 'string' && Array.isArray(v.emb) && typeof v.ms === 'number' ? [[v.name, { emb: v.emb as number[], ms: v.ms }] as const] : [])))
  } catch { return new Map() }
}
export function writeMeetingPrints(dir: string, prints: ReadonlyMap<string, VoicePrint>) {
  try {
    if (!prints.size) { rmSync(join(dir, PRINTS_FILE), { force: true }); return }
    const voices = [...prints].map(([name, p]) => ({ name, emb: compact(p.emb), ms: Math.round(p.ms) }))
    writeFileSync(join(dir, PRINTS_FILE + '.tmp'), JSON.stringify({ version: 1, voices }), { mode: 0o600 }); renameSync(join(dir, PRINTS_FILE + '.tmp'), join(dir, PRINTS_FILE))
  } catch (e) { console.warn('voices: could not keep what the voices of a meeting sounded like', e) }
}
/** a name moved to another in one meeting (the person named a speaker): its print moves with it */
export function renameMeetingPrint(dir: string, from: string, to: string): VoicePrint | undefined {
  const prints = readMeetingPrints(dir), p = prints.get(from)
  if (!p) return undefined
  prints.delete(from); prints.set(to, p)
  writeMeetingPrints(dir, prints)
  return p
}
/**
 * What the meetings kept, gone: every print (Forget all), or only those under one name (a voice forgotten).
 * meetingsDir holds a folder per meeting. Returns how many meetings had any to remove.
 */
export function forgetMeetingPrints(meetingsDir: string, name?: string): number {
  let n = 0
  let ids: string[] = []
  try { ids = readdirSync(meetingsDir) } catch { return 0 }
  for (const id of ids) {
    const dir = join(meetingsDir, id), prints = readMeetingPrints(dir)
    if (!prints.size) continue
    if (name === undefined) { rmSync(join(dir, PRINTS_FILE), { force: true }); n++; continue }
    const left = new Map([...prints].filter(([k]) => !sameName(k, name)))
    if (left.size !== prints.size) { writeMeetingPrints(dir, left); n++ }
  }
  return n
}
