import { describe, expect, it } from 'vitest'
import { clockAt, myZoomName, transcriptName, zoomTranscriptLog, type TimedEntry } from '../src/main/callNames/zoomTranscript'

/** an entry Zoom wrote at meeting time `ms` */
const at = (ms: number, name: string, text: string): TimedEntry => ({ name, text, fromMs: ms, toMs: ms })
const line = (startMs: number, endMs: number, text: string) => ({ startMs, endMs, text })

describe('transcriptName: who said a line, from Zoom\'s Transcript panel', () => {
  it('names the line Zoom wrote the same words for', () => {
    const entries = [at(12_000, 'Dana Smith', 'then they do the deconvolution at least for one fish'), at(20_000, 'Ann Lee', 'sounds good to me')]
    expect(transcriptName(line(10_000, 14_000, 'Then they do the deconvolution, at least for one fish.'), entries)).toBe('Dana Smith')
    expect(transcriptName(line(18_000, 19_500, 'Sounds good to me.'), entries)).toBe('Ann Lee')
  })

  it('takes words that differ a little (each side hears its own way), and an entry split in two', () => {
    const entries = [at(12_000, 'Dana Smith', 'then they do the deconvolution at least for one fish'), at(13_000, 'Dana Smith', 'with deconvolution inside')]
    expect(transcriptName(line(10_000, 14_000, 'So then they do deconvolution at least for a fish with the deconvolution inside'), entries)).toBe('Dana Smith')
  })

  it("waits for Zoom's lag: an entry written 10 s after the line still names it, one long after does not", () => {
    expect(transcriptName(line(10_000, 14_000, 'we should ship it on Friday then'), [at(24_000, 'Dana Smith', 'We should ship it on Friday then.')])).toBe('Dana Smith')
    expect(transcriptName(line(10_000, 14_000, 'we should ship it on Friday then'), [at(60_000, 'Dana Smith', 'We should ship it on Friday then.')])).toBeNull()
    // nor one written well before the line started
    expect(transcriptName(line(60_000, 64_000, 'we should ship it on Friday then'), [at(10_000, 'Dana Smith', 'We should ship it on Friday then.')])).toBeNull()
  })

  it('an entry still being written that spans the line counts while it is', () => {
    const long: TimedEntry = { name: 'Dana Smith', text: 'first we load the stack then we register the channels and then we run the deconvolution on each tile', fromMs: 2000, toMs: 40_000 }
    expect(transcriptName(line(20_000, 25_000, 'and then we run the deconvolution on each tile'), [long])).toBe('Dana Smith')
  })

  it('two people saying "Yeah." around the same line: no name; one person saying just that: their name', () => {
    expect(transcriptName(line(10_000, 10_500, 'Yeah.'), [at(12_000, 'Dana Smith', 'Yeah.'), at(13_000, 'Ann Lee', 'Yeah.')])).toBeNull()
    expect(transcriptName(line(10_000, 10_500, 'Yeah.'), [at(12_000, 'Dana Smith', 'Yeah.'), at(13_000, 'Ann Lee', 'I think so too')])).toBe('Dana Smith')
    // a "yeah" buried in someone's long sentence is not that line
    expect(transcriptName(line(10_000, 10_500, 'Yeah.'), [at(12_000, 'Dana Smith', 'yeah so what I wanted to say about the budget is this')])).toBeNull()
  })

  it('two people with close lines: a name only when one is clearly closer', () => {
    const entries = [at(12_000, 'Dana Smith', 'I think we should ship it'), at(13_000, 'Ann Lee', 'I think we should wait')]
    expect(transcriptName(line(10_000, 12_000, 'I think we should'), entries)).toBeNull()
    expect(transcriptName(line(10_000, 12_000, 'I think we should ship it'), entries)).toBe('Dana Smith')
  })

  it("never gives the other side my own entries, and with none or nothing alike it answers nothing", () => {
    const entries = [at(12_000, 'Alex Morgan', 'let us look at the numbers again')]
    expect(transcriptName(line(10_000, 12_000, 'let us look at the numbers again'), entries, ['alex morgan'])).toBeNull()
    expect(transcriptName(line(10_000, 12_000, 'let us look at the numbers again'), [])).toBeNull()
    expect(transcriptName(line(10_000, 12_000, 'the weather is lovely in Lisbon'), [at(12_000, 'Dana Smith', 'please share your screen now')])).toBeNull()
    expect(transcriptName(line(10_000, 12_000, ''), entries)).toBeNull()
  })
})

describe('myZoomName: my own name in Zoom, from my own lines', () => {
  const entries = [
    at(5_000, 'Laptop 42', 'can everyone hear me fine'), at(15_000, 'Laptop 42', 'let me share my screen now'), at(25_000, 'Laptop 42', 'this is the plan for the quarter'),
    at(35_000, 'Dana Smith', 'looks good to me overall'),
  ]
  it('is the name whose entries say my lines', () => {
    const mine = [line(3_000, 5_000, 'Can everyone hear me fine?'), line(13_000, 15_000, 'Let me share my screen now.'), line(23_000, 25_000, 'This is the plan for the quarter.')]
    expect(myZoomName(mine, entries)).toBe('Laptop 42')
  })
  it('needs three of my lines to agree', () => {
    expect(myZoomName([line(3_000, 5_000, 'Can everyone hear me fine?')], entries)).toBeNull()
    expect(myZoomName([], entries)).toBeNull()
  })
})

describe('zoomTranscriptLog: each entry once, timed when Zoom wrote it', () => {
  const T = new Date(2026, 11, 2, 11, 12, 20).getTime()
  const minute = 11 * 60 + 12

  it('keeps an entry seen in many readings once, timed by the reading that first showed it', () => {
    const log = zoomTranscriptLog()
    for (let t = T - 4000; t < T; t += 500) log.add(t, [])
    for (let t = T; t < T + 5000; t += 500) log.add(t, [{ name: 'Dana Smith', minute, text: 'hello there everyone' }])
    expect(log.timed(T - 10_000)).toEqual([{ name: 'Dana Smith', text: 'hello there everyone', fromMs: 10_000, toMs: 10_000 }])
  })

  it('an entry being spoken grows in place, and finishing it is still the same entry', () => {
    const log = zoomTranscriptLog()
    log.add(T - 500, [])
    log.add(T, [{ name: 'Dana Smith', minute, text: 'Yeah, I know what you mean', open: true }])
    log.add(T + 500, [{ name: 'Dana Smith', minute, text: "Yeah, I know what you mean, but this doesn't", open: true }])
    log.add(T + 1000, [{ name: 'Dana Smith', minute, text: "Yeah, I know what you mean, but this doesn't necessarily change anything." }])
    expect(log.timed(T)).toEqual([{ name: 'Dana Smith', text: "Yeah, I know what you mean, but this doesn't necessarily change anything.", fromMs: 0, toMs: 1000 }])
  })

  it('a second entry with other words is another entry, even from the same person in the same minute', () => {
    const log = zoomTranscriptLog()
    log.add(T, [{ name: 'Dana Smith', minute, text: 'then they do the deconvolution' }])
    log.add(T + 500, [{ name: 'Dana Smith', minute, text: 'then they do the deconvolution' }, { name: 'Dana Smith', minute, text: 'with deconvolution inside' }])
    expect(log.entries.map((e) => e.text)).toEqual(['then they do the deconvolution', 'with deconvolution inside'])
  })

  it('entries already there when the panel is first read are placed in their own minute, not when they were read', () => {
    const log = zoomTranscriptLog()
    log.add(T, [{ name: 'Dana Smith', minute: minute - 10, text: 'earlier words' }, { name: 'Ann Lee', minute, text: 'just now' }])
    const [early, now] = log.timed(0)
    const tenAgo = clockAt(T, minute - 10)
    expect(early).toMatchObject({ fromMs: tenAgo, toMs: tenAgo + 90_000 })
    expect(now.fromMs).toBe(clockAt(T, minute))
    expect(now.toMs).toBe(T)
    // a clock far from this one (another zone, a day-old entry) is dropped
    log.add(T + 500, [{ name: 'Bo Park', minute: (minute + 600) % 1440, text: 'not this clock' }])
    expect(log.entries).toHaveLength(2)
  })

  it('reads 12-hour and 24-hour minutes the same way: the clock minute nearest the reading', () => {
    expect(clockAt(T, minute)).toBe(new Date(2026, 11, 2, 11, 12).getTime())
    // just after midnight, an entry from 23:59 is yesterday's
    const night = new Date(2026, 11, 3, 0, 0, 30).getTime()
    expect(clockAt(night, 23 * 60 + 59)).toBe(new Date(2026, 11, 2, 23, 59).getTime())
  })
})
