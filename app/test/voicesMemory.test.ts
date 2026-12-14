import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore, type Store } from '../src/main/store'
import { createQueue } from '../src/main/notes/queue'
import { hookVoices, type TellApart } from '../src/main/voices'
import { nameVoices } from '../src/main/voices/assign'
import { sureCallVoices, CALL_MIN_MS } from '../src/main/voices/calls'
import { forgetMeetingPrints, matchVoices, MAX_SAMPLES, PRINTS_FILE, readMeetingPrints, renameMeetingPrint, voiceMemory, writeMeetingPrints, type VoicePrint } from '../src/main/voices/memory'
import { namePrints } from '../src/main/voices/learned'
import { voiceTurns, RATE, type Engine } from '../src/main/voices/run'

const dirs: string[] = []
const stores: Store[] = []
afterEach(() => {
  stores.splice(0).forEach((s) => s.close())
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }))
})
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'yogurt-memory-')); dirs.push(d); return d }

/** a voice: a direction of its own in 8 dimensions, a little off it in each meeting (nudge) */
const DIM = 8
const voice = (k: number, nudge = 0, j = (k + 3) % DIM): number[] => Array.from({ length: DIM }, (_, i) => (i === k ? 1 : 0) + (i === j ? nudge : 0))
const print = (k: number, ms = 60_000, nudge = 0.15): VoicePrint => ({ emb: voice(k, nudge), ms })

describe('remembered voices: matching a meeting\'s voices', () => {
  const ana = { name: 'Ana Ruiz', samples: [{ ...print(0, 60_000, 0), at: 1 }] }
  const bo = { name: 'Bo Park', samples: [{ ...print(1, 60_000, 0), at: 1 }] }
  it('a voice clearly like a remembered one takes its name; one like no one stays unnamed', () => {
    const got = matchVoices(new Map([[0, print(1)], [1, print(0)], [2, print(5)]]), [ana, bo])
    expect(got).toEqual(new Map([[0, 'Bo Park'], [1, 'Ana Ruiz']]))
  })
  it('a voice between two remembered voices is no one: unsure stays a number', () => {
    // equally like Ana and Bo
    const between = { emb: [1, 1, 0, 0, 0, 0, 0, 0.2], ms: 60_000 }
    expect(matchVoices(new Map([[0, between]]), [ana, bo])).toEqual(new Map())
    // like Ana, but not by the margin over Bo
    const lean = { emb: [1, 0.9, 0, 0, 0, 0, 0, 0], ms: 60_000 }
    expect(matchVoices(new Map([[0, lean]]), [ana, bo])).toEqual(new Map())
  })
  it('a name two voices would take goes to neither, unless one is clearly surer', () => {
    expect(matchVoices(new Map([[0, print(0, 60_000, 0.1)], [1, print(0, 60_000, 0.12)]]), [ana, bo])).toEqual(new Map())
    expect(matchVoices(new Map([[0, print(0, 60_000, 0)], [1, print(0, 60_000, 0.8)]]), [ana, bo], { match: 0.6 })).toEqual(new Map([[0, 'Ana Ruiz']]))
  })
  it('a voice with too little speech is not held against them', () => {
    expect(matchVoices(new Map([[0, print(0, 4000)]]), [ana])).toEqual(new Map())
  })
  it('skips a name it is told to (the person\'s own names on a call)', () => {
    expect(matchVoices(new Map([[0, print(0)]]), [ana], { skip: (n) => n === 'Ana Ruiz' })).toEqual(new Map())
  })
})

describe('remembered voices: the file', () => {
  it('keeps names and a few meetings of each voice, forgets one or all, and comes back after a restart', () => {
    const file = join(tmp(), 'voices-remembered.json'), logs: string[] = []
    const m = voiceMemory(file, { now: () => 5, log: (s) => logs.push(s) })
    expect(m.remember('Ana Ruiz', print(0))).toBe(true)
    expect(m.remember('Bo Park', print(1))).toBe(true)
    for (let i = 0; i < MAX_SAMPLES + 2; i++) m.remember('ana ruiz', print(0))
    expect(m.list()).toEqual([{ name: 'Ana Ruiz', meetings: MAX_SAMPLES, updatedAt: 5 }, { name: 'Bo Park', meetings: 1, updatedAt: 5 }])
    // too little speech: nothing is kept
    expect(m.remember('Cy Lee', print(2, 3000))).toBe(false)
    const again = voiceMemory(file, { log: () => {} })
    expect(again.list().map((v) => v.name)).toEqual(['Ana Ruiz', 'Bo Park'])
    expect(matchVoices(new Map([[0, print(1)]]), again.all())).toEqual(new Map([[0, 'Bo Park']]))
    // a forgotten voice is never matched again
    again.forget('Bo Park')
    expect(matchVoices(new Map([[0, print(1)]]), voiceMemory(file, { log: () => {} }).all())).toEqual(new Map())
    again.forgetAll()
    expect(existsSync(file)).toBe(false)
    expect(voiceMemory(file, { log: () => {} }).list()).toEqual([])
    // main.log: counts only, never a name or a number from a voice
    expect(logs.join('\n')).not.toMatch(/Ana|Bo|Cy|0\.\d/)
  })
  it('a broken file is no voices', () => {
    const file = join(tmp(), 'voices-remembered.json')
    require('node:fs').writeFileSync(file, '{"voices":[{"name":"X","samples":[{"emb":"no"}]}')
    expect(voiceMemory(file, { log: () => {} }).list()).toEqual([])
  })
  it('a meeting keeps its voices under their names there: renamed with them, and all gone with Forget all', () => {
    const root = tmp(), dir = join(root, 'm1')
    mkdirSync(dir)
    writeMeetingPrints(dir, new Map([['Speaker 2', print(3)], ['', print(4)]]))
    expect([...readMeetingPrints(dir).keys()]).toEqual(['Speaker 2', ''])
    expect(renameMeetingPrint(dir, 'Speaker 2', 'Cy Lee')?.ms).toBe(60_000)
    expect([...readMeetingPrints(dir).keys()].sort()).toEqual(['', 'Cy Lee'])
    expect(renameMeetingPrint(dir, 'Speaker 9', 'Nobody')).toBeUndefined()
    // a voice forgotten: only its print goes
    expect(forgetMeetingPrints(root, 'cy lee')).toBe(1)
    expect([...readMeetingPrints(dir).keys()]).toEqual([''])
    expect(forgetMeetingPrints(root)).toBe(1)
    expect(existsSync(join(dir, PRINTS_FILE))).toBe(false)
  })
})

describe('the voices of a call: only the sure ones are numbered (#323)', () => {
  const line = (i: number, voice: number, ms = 2000) => ({ startMs: i * 3000, endMs: i * 3000 + ms, voice })
  it('a voice with too little speech is set aside, alike voices are one, and the rest numbered by how much they spoke', () => {
    const turns = [
      ...Array.from({ length: 12 }, (_, i) => line(i, 2)), // 24 s: sure
      ...Array.from({ length: 6 }, (_, i) => line(20 + i, 0)), // 12 s on its own...
      ...Array.from({ length: 6 }, (_, i) => line(30 + i, 3)), // ...and 12 s of the same voice heard a little differently
      line(40, 1), line(41, 1), // 4 s: unsure
    ]
    const prints = [{ emb: voice(5), ms: 12_000 }, { emb: voice(6), ms: 4000 }, { emb: voice(4), ms: 24_000 }, { emb: voice(5, 0.3), ms: 12_000 }]
    const r = sureCallVoices(turns, prints)
    expect(r).toMatchObject({ voices: 2, unsure: 1, joined: 1 })
    // the joined voice spoke 24 s like the other: both numbered, the unsure one's lines left out
    expect(r.turns).toHaveLength(24)
    expect(new Set(r.turns.filter((t) => t.startMs >= 60_000).map((t) => t.voice)).size).toBe(1)
    expect(r.prints.size).toBe(2)
  })
  it('one sure voice is nobody to tell apart', () => {
    const r = sureCallVoices(Array.from({ length: 12 }, (_, i) => line(i, 0)), [{ emb: voice(1), ms: 24_000 }])
    expect(r.voices).toBe(1)
    expect(CALL_MIN_MS).toBeGreaterThan(8000)
  })
})

describe('which name a voice takes', () => {
  // lines of three voices: 0 has two lines named by the call app, 1 Zoom showed unmuted, 2 a remembered voice, 3 no one
  const lines = Array.from({ length: 16 }, (_, i) => ({ id: i, startMs: i * 1000, endMs: i * 1000 + 900, speaker: null as string | null }))
  const turns = lines.map((l) => ({ startMs: l.startMs, endMs: l.endMs, voice: l.id % 4 }))
  it("the call app's names first, then who was unmuted, then a remembered voice, then a number", () => {
    const named = [...lines]
    for (const i of [0, 4, 8]) named[i] = { ...named[i], speaker: 'Priya Nair' }
    const out = nameVoices(named, turns, 4, { known: new Map([[1, 'Dana Lund'], [0, 'Not Priya']]), remembered: new Map([[2, 'Ana Ruiz'], [1, 'Not Dana']]) })
    const by = new Map(out.map((o) => [o.id, o.speaker]))
    expect(by.get(12)).toBe('Priya Nair')
    expect(by.get(1)).toBe('Dana Lund')
    expect(by.get(2)).toBe('Ana Ruiz')
    expect(by.get(3)).toBe('Speaker 1')
  })
  it('a remembered name already on the meeting\'s lines is someone else\'s there', () => {
    const named = lines.map((l, i) => (i === 0 ? { ...l, speaker: 'Ana Ruiz' } : l))
    const out = nameVoices(named, turns, 4, { remembered: new Map([[2, 'Ana Ruiz']]) })
    expect(out.find((o) => o.id === 2)?.speaker).toMatch(/^Speaker \d$/)
  })
  it('on a call with numbers off, a remembered voice still names its lines and the rest stay as they are', () => {
    const out = nameVoices(lines, turns, 4, { remembered: new Map([[2, 'Ana Ruiz']]), numbers: false })
    expect(new Set(out.map((o) => o.speaker))).toEqual(new Set(['Ana Ruiz']))
  })
})

describe('what voices sound like comes out of the pass', () => {
  it('each voice has a print: the average of its raw windows, and how long it spoke', async () => {
    const engine: Engine = { embed: (s) => Float32Array.from(s[0] > 0 ? [1, 0.02, 0] : [0, 0.02, 1]) }
    const spans = Array.from({ length: 60 }, (_, i) => ({ startMs: i * 1000, endMs: i * 1000 + 900 }))
    async function* audio() { yield new Float32Array(30 * RATE).fill(0.5); yield new Float32Array(30 * RATE).fill(-0.5) }
    const r = await voiceTurns(audio(), spans, engine)
    expect(r.prints).toHaveLength(2)
    for (const p of r.prints!) { expect(p.ms).toBe(27_000); expect(Math.hypot(...p.emb)).toBeCloseTo(1) }
    expect(r.prints![r.turns[0].voice].emb[0]).toBeGreaterThan(0.99)
  })
  it("on a named call only names the voices agree with, over enough speech, are printed", () => {
    const w = (k: number) => Array.from({ length: 10 }, () => Float32Array.from(voice(k)))
    const lines = [
      { startMs: 0, endMs: 9000, name: 'Ana Ruiz', embs: w(0) },
      { startMs: 10_000, endMs: 19_000, name: 'Bo Park', embs: w(1) },
      // a short word under someone else's name: not an example
      { startMs: 20_000, endMs: 21_000, name: 'Bo Park', embs: w(0).slice(0, 1) },
      { startMs: 22_000, endMs: 31_000, name: 'Cy Lee', embs: w(2) },
    ]
    const got = namePrints(lines, ['Ana Ruiz', 'Bo Park', 'Ana Ruiz', 'Dana Lund'])
    expect(got.map((p) => [p.name, p.ms])).toEqual([['Ana Ruiz', 9000], ['Bo Park', 9000]])
  })
})

/** a finished call (or a room), its voices told apart by a stand-in, with the settings asked for */
function setup(o: { speakers?: Array<string | null>; room?: boolean; tellApart?: TellApart; onCalls?: boolean; remember?: boolean; keep?: ReadonlySet<number>; memoryFile?: string; app?: string | null; catchUp?: boolean }) {
  const root = tmp()
  const store = openStore(join(root, 'yogurt.db'))
  stores.push(store)
  const m = store.createMeeting({ title: 'Sync', startedAt: 1, endedAt: 2, eventId: null, app: o.app === undefined ? 'Zoom' : o.app, attendees: [], state: 'stopped' })
  const speakers = o.speakers ?? Array(26).fill(null)
  store.addSegments([
    { meetingId: m.id, track: 'me' as const, startMs: 0, endMs: 900, text: 'Shall we start?', speaker: o.room ? null : null },
    ...speakers.map((speaker, i) => ({ meetingId: m.id, track: (o.room ? 'me' : 'them') as 'me' | 'them', startMs: 1000 + i * 2000, endMs: 2800 + i * 2000, text: `Line ${i + 1}.`, speaker })),
  ])
  const meetingDir = join(root, 'meetings', m.id)
  mkdirSync(meetingDir, { recursive: true })
  const logs: string[] = [], asked: Array<Parameters<TellApart>[0]> = []
  const memory = voiceMemory(o.memoryFile ?? join(root, 'voices-remembered.json'), { log: (s) => logs.push(s) })
  let remember = o.remember ?? false, onCalls = o.onCalls ?? false
  const voices = hookVoices({
    store, queue: createQueue({ recording: () => false, smallMac: false }), on: () => true, model: () => '/models/voices/voice.onnx',
    trackFile: (_id, track) => `/meetings/${track}.ogg`, helper: () => '/bin/yogurt-audio',
    tellApart: (r, s) => { asked.push(r); return (o.tellApart ?? twoSure)(r, s) },
    changed: () => {}, log: (s) => logs.push(s), myNames: () => ['Me Myself'],
    onCalls: () => onCalls, memory: { on: () => remember, voices: memory, dirOf: () => meetingDir },
    ...(o.keep ? { keep: () => o.keep! } : {}),
    ...(o.catchUp ? { passed: { version: () => undefined, add: () => {} }, meetings: () => [m.id] } : {}),
  })
  const side = () => store.segments(m.id).filter((s) => (o.room ? s.track === 'me' && s.startMs >= 1000 : s.track === 'them'))
  return { store, m, voices, logs, asked, memory, meetingDir, side, speakers: () => side().map((s) => s.speaker), set: (x: { remember?: boolean; onCalls?: boolean }) => { remember = x.remember ?? remember; onCalls = x.onCalls ?? onCalls } }
}
/** two voices taking turns, each surely someone (13 lines, 23 s), sounding like voice 0 and voice 1 */
const twoSure: TellApart = async (r) => ({ turns: r.spans.map((s, i) => ({ ...s, voice: i % 2 })), voices: 2, prints: [print(0, 23_400, 0), print(1, 23_400, 0)] })

describe('telling the other side of a call apart (Tell voices apart on calls)', () => {
  it('off: a call is never numbered, nothing is listened to', async () => {
    const s = setup({ onCalls: false, app: 'Teams' })
    await s.voices.run(s.m.id)
    expect(s.asked).toHaveLength(0)
    expect(new Set(s.speakers())).toEqual(new Set([null]))
  })
  it('on: the sure voices of a call the app named no one on become Speaker 1 and Speaker 2', async () => {
    const s = setup({ onCalls: true, app: 'Teams' })
    await s.voices.run(s.m.id)
    expect(s.speakers().slice(0, 4)).toEqual(['Speaker 1', 'Speaker 2', 'Speaker 1', 'Speaker 2'])
    expect(s.logs.at(-1)).toMatch(/2 told apart .* 26 of 26 lines of the other side named; a call: 0 voices too unsure to number, 0 joined as one$/)
  })
  it('on, with one sure voice and one that spoke too little: nobody is numbered, the lines stay Them', async () => {
    const s = setup({ onCalls: true, tellApart: async (r) => ({ turns: r.spans.map((sp, i) => ({ ...sp, voice: i < 24 ? 0 : 1 })), voices: 2, prints: [print(0), print(1, 3600)] }) })
    await s.voices.run(s.m.id)
    expect(new Set(s.speakers())).toEqual(new Set([null]))
    expect(s.logs.at(-1)).toMatch(/a call: 1 voices too unsure to number, 0 joined as one, none numbered/)
  })
  it("on: a call the app named people on is still left to its names (#229), and a line Zoom's transcript named keeps its name", async () => {
    const speakers: Array<string | null> = ['Priya Nair', 'Dana Lund', 'Priya Nair', null]
    // the voices say the first line was Dana's; Zoom's transcript said Priya
    const probe = setup({ speakers })
    const s = setup({ onCalls: true, speakers, keep: new Set([probe.side()[0].id]), tellApart: async (r) => ({ turns: [], voices: 0, named: [{ ...r.spans[0], name: 'Dana Lund', was: 'Priya Nair' }] }) })
    await s.voices.run(s.m.id)
    expect(s.asked[0].names).toEqual(speakers)
    expect(s.speakers()).toEqual(['Priya Nair', 'Dana Lund', 'Priya Nair', null])
  })
  it('a call from before the setting was turned on is not numbered by itself afterwards', async () => {
    const s = setup({ onCalls: true, catchUp: true })
    s.voices.catchUp()
    await new Promise((r) => setTimeout(r, 30))
    expect(s.asked).toHaveLength(0)
    expect(new Set(s.speakers())).toEqual(new Set([null]))
  })
  it('a line Zoom\'s transcript named is never given a number, even with no name on it', async () => {
    const probe = setup({ onCalls: true })
    const first = probe.side()[0].id
    const s = setup({ onCalls: true, keep: new Set([first]) })
    await s.voices.run(s.m.id)
    expect(s.speakers()[0]).toBeNull()
    expect(s.speakers()[1]).toBe('Speaker 2')
  })
})

describe('remembering voices across meetings', () => {
  it('a voice named in one meeting is recognised in the next; an unsure one stays a number; a forgotten one is not matched', async () => {
    const file = join(tmp(), 'voices-remembered.json')
    // meeting 1: two voices numbered, then the person names Speaker 2
    const one = setup({ onCalls: true, remember: true, memoryFile: file })
    await one.voices.run(one.m.id)
    expect([...one.voices.prints(one.m.id).keys()].sort()).toEqual(['Speaker 1', 'Speaker 2'])
    expect(one.voices.nameSpeaker(one.m.id, 'Speaker 2', 'Ana Ruiz')).toEqual({ lines: 13, remembered: true })
    expect(one.speakers().slice(0, 2)).toEqual(['Speaker 1', 'Ana Ruiz'])
    expect(voiceMemory(file, { log: () => {} }).list().map((v) => v.name)).toEqual(['Ana Ruiz'])
    // meeting 2: Ana's voice is the first one heard now
    const two = setup({ onCalls: true, remember: true, memoryFile: file, tellApart: async (r) => ({ turns: r.spans.map((s, i) => ({ ...s, voice: i % 2 })), voices: 2, prints: [print(1, 23_400, 0.2), print(4, 23_400, 0)] }) })
    await two.voices.run(two.m.id)
    expect(two.speakers().slice(0, 2)).toEqual(['Ana Ruiz', 'Speaker 1'])
    expect(two.logs.at(-1)).toMatch(/; 1 recognised from 1 remembered voices$/)
    // meeting 3: a voice halfway between Ana and someone else is not her
    const three = setup({ onCalls: true, remember: true, memoryFile: file, tellApart: async (r) => ({ turns: r.spans.map((s, i) => ({ ...s, voice: i % 2 })), voices: 2, prints: [{ emb: [0, 1, 1.2, 0, 0, 0, 0, 0], ms: 23_400 }, print(4, 23_400, 0)] }) })
    await three.voices.run(three.m.id)
    expect(three.speakers().slice(0, 2)).toEqual(['Speaker 1', 'Speaker 2'])
    // meeting 4: forgotten, Ana's voice is a number again
    voiceMemory(file, { log: () => {} }).forget('Ana Ruiz')
    const four = setup({ onCalls: true, remember: true, memoryFile: file, tellApart: async (r) => ({ turns: r.spans.map((s, i) => ({ ...s, voice: i % 2 })), voices: 2, prints: [print(1, 23_400, 0.2), print(4, 23_400, 0)] }) })
    await four.voices.run(four.m.id)
    expect(four.speakers().slice(0, 2)).toEqual(['Speaker 1', 'Speaker 2'])
  })
  it('a remembered voice names the other side of a one-voice call, which is never numbered', async () => {
    const file = join(tmp(), 'voices-remembered.json')
    voiceMemory(file, { log: () => {} }).remember('Ana Ruiz', print(0, 60_000, 0))
    const s = setup({ onCalls: true, remember: true, memoryFile: file, tellApart: async (r) => ({ turns: r.spans.map((sp) => ({ ...sp, voice: 0 })), voices: 1, prints: [print(0, 46_800, 0.1)] }) })
    await s.voices.run(s.m.id)
    expect(new Set(s.speakers())).toEqual(new Set(['Ana Ruiz']))
  })
  it('naming Them on a one-voice call remembers that voice', async () => {
    const s = setup({ onCalls: true, remember: true, tellApart: async (r) => ({ turns: r.spans.map((sp) => ({ ...sp, voice: 0 })), voices: 1, prints: [print(3, 46_800, 0)] }) })
    await s.voices.run(s.m.id)
    expect(new Set(s.speakers())).toEqual(new Set([null]))
    expect(s.voices.nameSpeaker(s.m.id, null, 'Bo Park')).toEqual({ lines: 26, remembered: true })
    expect(s.memory.list().map((v) => v.name)).toEqual(['Bo Park'])
  })
  it('off: nothing is kept, and naming a speaker only renames the lines', async () => {
    const s = setup({ onCalls: true, remember: false })
    await s.voices.run(s.m.id)
    expect(existsSync(join(s.meetingDir, PRINTS_FILE))).toBe(false)
    expect(s.voices.nameSpeaker(s.m.id, 'Speaker 1', 'Cy Lee')).toEqual({ lines: 13, remembered: false })
    expect(s.memory.size()).toBe(0)
  })
  it('in a room, a remembered voice is recognised too', async () => {
    const file = join(tmp(), 'voices-remembered.json')
    voiceMemory(file, { log: () => {} }).remember('Ana Ruiz', print(1, 60_000, 0))
    const s = setup({ room: true, remember: true, memoryFile: file, app: null })
    // the room's first line (Shall we start?) is the first voice's too: the side's lines start on voice 1
    await s.voices.run(s.m.id)
    expect(s.speakers().slice(0, 2)).toEqual(['Ana Ruiz', 'Speaker 1'])
  })
  it("on a named call, the call app's names whose voices agree are remembered; the person's own name never", async () => {
    const s = setup({ remember: true, speakers: ['Priya Nair', 'Dana Lund', 'Me Myself', null], tellApart: async () => ({ turns: [], voices: 0, named: [],
      namePrints: [{ name: 'Priya Nair', ...print(2) }, { name: 'Me Myself', ...print(3) }, { name: 'Dana Lund', ...print(4, 5000) }] }) })
    await s.voices.run(s.m.id)
    expect(s.memory.list().map((v) => v.name)).toEqual(['Priya Nair'])
    expect(s.logs.at(-1)).toMatch(/1 voices remembered from the call app's names/)
    // main.log never has a name
    expect(s.logs.join('\n')).not.toMatch(/Priya|Dana|Myself/)
  })
  it('the prints file and the remembered file are only numbers and names, nothing said', async () => {
    const s = setup({ onCalls: true, remember: true })
    await s.voices.run(s.m.id)
    s.voices.nameSpeaker(s.m.id, 'Speaker 1', 'Ana Ruiz')
    expect(readFileSync(join(s.meetingDir, PRINTS_FILE), 'utf8')).not.toMatch(/Line \d/)
  })
})
