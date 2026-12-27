import test from 'node:test'
import assert from 'node:assert/strict'
import { score } from '../src/audio/score.ts'
import { convertStrudel } from '../src/import/community.ts'
import { limits, SourceError } from '../src/project/read.ts'
import { createSession } from '../src/session/session.ts'

const convert = (text: string) => {
  const { source, changes } = convertStrudel(text, 'Example')
  const project = score(source)
  assert.ok(project.tracks.every(track => track.grid?.length === project.length))
  return { ...project, changes }
}

test('reads labelled layers, static expressions and multi-line patterns into editable bars', () => {
  const project = convert(`// Simple test
    const bpm = 96
    setcpm(bpm / 4)
    const voice = x => note(x).sound("tri").cutoff(1400)
    one: voice(\`60 ~
        62 ~\`).gain(.25)
    _: s("hh")
    $: s("bd*4, ~ sd, hh*8").bank("Example")._pianoroll()
  `)
  assert.equal(project.title, 'Simple test')
  assert.equal(project.bpm, 96)
  assert.equal(project.length, 8)
  const [voice, kick, snare, hat] = project.tracks
  assert.deepEqual(project.tracks.map(t => t.synth), ['triangle', 'sbd', 'pink', 'white'])
  assert.equal(voice.name, 'one')
  assert.equal(voice.controls.lpf?.value, 1400)
  assert.equal(voice.controls.gain?.value, .25)
  assert.deepEqual(voice.events.slice(0, 2).map(e => [e.note, e.start]), [['c4', 0], ['d4', .5]])
  assert.deepEqual([kick, snare, hat].map(t => t.events.length), [32, 8, 64])
  assert.equal(snare.events[0].start, .5)
  assert.ok(project.changes.some(change => change.includes('bank')))
  assert.ok(!project.source.includes('Example'))
})

test('keeps voices with the same synth separate, including scale steps below the root and per-bar controls', () => {
  const { tracks, bpm } = convert(`setcps(0.4)
    const root = "D3:minor"
    stack(n("0 -1 2 ~").scale(root).sound("sine").lpf("<900 300>"),
          note(64).s("sine").adsr(".01:.2:.5:.25"))
  `)
  assert.equal(bpm, 96)
  assert.equal(tracks.length, 2)
  assert.deepEqual(tracks[0].events.slice(0, 3).map(e => e.note), ['d3', 'c3', 'f3'])
  assert.deepEqual(tracks[0].controls.lpf?.bars, [900, 300, 900, 300, 900, 300, 900, 300])
  assert.equal(tracks[1].controls.attack?.value, .01)
  assert.equal(tracks[1].controls.release?.value, .25)
})

test('arranges sections with rests, euclidean pulses, sample indices and velocity', () => {
  const project = convert(`const a = sound("bd:2(3,8)").gain("1 .5")
    arrange([2, a], [1, silence], [1, "60".note().s("square").vel(.7)])`)
  assert.equal(project.length, 4)
  assert.equal(project.tracks[0].events.length, 6)
  assert.ok(project.tracks[0].events.some(event => event.velocity === .5))
  assert.ok(project.changes.some(change => change.includes('first take')))
  assert.deepEqual(project.tracks[1].events, [{ start: 3, duration: 1, note: 'c4', velocity: .7 }])
})

test('says when grid timing, length or track count changes', () => {
  const odd = convert('s("bd*3").bank("Kit")')
  assert.ok(odd.changes.some(change => change.includes('nearest step')))
  const long = convert('arrange([40, s("hh")])')
  assert.equal(long.length, 32)
  assert.ok(long.changes.some(change => change.includes('32 bars')))
  const full = convert('stack(' + Array(9).fill('note(60)').join(',') + ')')
  assert.equal(full.tracks.length, 8)
  assert.ok(full.changes.some(change => change.includes('Left out 1')))
})

test('a conversion is one reversible revision and a failed conversion leaves the draft alone', () => {
  const original = 'note("c3").s("sine")'
  const session = createSession(original)
  session.setDraft('s("bd")')
  assert.throws(() => session.applyDraft(undefined, 's("bd")'), SourceError)
  assert.equal(session.draft, 's("bd")')
  const { source } = convertStrudel(session.draft, 'Example')
  session.applyDraft(undefined, source)
  assert.equal(session.dirty, false)
  assert.equal(session.project.source, source)
  session.undo()
  assert.equal(session.project.source, original)
  session.redo()
  assert.equal(session.project.source, source)
})

test('refuses scripts and unbounded patterns before querying and never resolves sample URLs', () => {
  for (const text of [
    'window.name = "bad"; s("bd")', 's("bd").constructor("return window")()', 's("bd")["gain"](1)',
    'note(fetch("https://example.invalid"))', 'note(\`${alert()}\`)', 'import("x"); s("bd")',
    'const f = x => f(x); f(1)', 'let a = s("bd"); a = a.fast(2); a',
    's("bd*999999")', 's("[[bd*64]*64]*64")', 's("bd(1,999999)")', 's("bd!1e20")',
    's("bd").fast(10000000)', 's("bd").euclid(1,1000000)', 'note(1/0)', 's("bd").gain(-1)', 's("bd").gain(1e30)',
    's("bd").lpf(50000)', 'note("c4").s("sine").unknown(1)', ' '.repeat(limits.source) + 's("bd")',
  ]) assert.throws(() => convertStrudel(text, 'test'), text)
  const result = convert('await samples("https://example.invalid"); s("bd:3")')
  assert.ok(result.changes.some(change => change.includes('samples()')))
  assert.ok(!result.source.includes('https'))
})

test('samples modulations, recognizes solo and mute labels, and keeps fast cycles in time', () => {
  const project = convert(`setcps(1)
    muted_: s("sd")
    $: s("bd")
    S$: note(60).s("sine").lpf(sine.range(300, 900).slow(8))
    $: s("hh")
  `)
  assert.equal(project.bpm, 120)
  assert.equal(project.tracks.length, 1)
  assert.equal(project.tracks[0].synth, 'sine')
  assert.equal(project.tracks[0].events[1].start, .5)
  assert.ok(project.tracks[0].controls.lpf?.bars)
  assert.ok(project.changes.some(change => change.includes('cycles per bar')))
  assert.ok(project.changes.some(change => change.includes('Simplified changes')))
})

test('turns basic chord symbols into playable pitches and reports the voicing', () => {
  const project = convert('chord("Dm7").sound("triangle")')
  assert.deepEqual(project.tracks[0].events.slice(0, 4).map(e => e.note), ['d4', 'f4', 'a4', 'c5'])
  assert.ok(project.changes.some(change => change.includes('voicings')))
})

test('long grids with REPL aliases and a tempo fraction open natively without losing bars or comments', () => {
  const pattern = (step: string) => '<' + Array(24).fill('[' + Array(16).fill(step).join(' ') + ']').join(' ') + '>'
  const track = `note("${pattern('c4')}").vel("${pattern('0.5')}").sound("triangle").rsize(2)`
  const source = `// Long session\nsetcpm(96 / 4)\nstack(\n  // Part A\n  ${track},\n  // Part B\n  ${track}\n)`
  const session = createSession(source)
  assert.equal(session.project.source, source)
  assert.equal(session.project.length, 24)
  assert.equal(session.project.bpm, 96)
  assert.equal(session.project.tracks[0].name, 'Part A')
  assert.ok(session.project.tracks.every(t => t.grid?.length === 24 && t.events.length === 384 &&
    t.events.every(event => event.velocity === 0.5) && t.controls.roomsize?.value === 2))
  session.setTempo(120)
  assert.equal(session.project.source, source.replace('96 / 4', '30'))
  session.undo()
  assert.equal(session.project.source, source)
  for (const arg of ['120 / 0', '120 / four()', '120 / "4"', '120 / 4, 1']) {
    assert.throws(() => score(source.replace('96 / 4', arg)), SourceError)
  }
  assert.throws(() => score('note("c4").sound("tri")'), SourceError)
  assert.equal(convert('note("c4").sound("tri")').tracks[0].synth, 'triangle')
})

test('selects and restarts sections from arrays and objects, then applies shared effects', () => {
  const song = convert(`
    register('selectPart', (parts, pat) => pat.pickRestart(parts))
    const play = (x, level = .5) => x.s('tri').gain(level)
    const parts = { first: note("<60 61>"), other: note(63) }
    $: "<first other first>".selectPart(parts).apply(play)
    $: "<0 1>".pickRestart(["bd", "hh"]).pickOut({bd:s('bd'), hh:s('hh')})
    all(x => x.room(.2))
  `)
  assert.equal(song.length, 32)
  assert.deepEqual(song.tracks.map(t => t.synth), ['triangle', 'sbd', 'white'])
  assert.deepEqual(song.tracks[0].events.slice(0, 3).map(e => e.note), ['c4', 'd#4', 'c4'])
  assert.equal(song.tracks[0].controls.gain?.value, .5)
  assert.ok(song.tracks.every(t => t.controls.room?.value === .2))
  assert.equal(song.tracks[1].events.length, 16)
  assert.equal(song.tracks[2].events[0].start, 1)
})

test('applies tonal scales, accidentals, voicing dictionaries and per-event transposition', () => {
  const input = `setDefaultVoicings("legacy")
    const map = { "": ["0 4 7"] }
    $: chord("C").dict(map).mode("root").anchor("c4").voicing().piano()
    $: n("0").scale("<C4:major D4:minor>").transpose("<0 12>").s("triangle")
    $: note("F##4 Bbb4").s("sine")`
  const { tracks } = convert(input)
  assert.deepEqual(tracks[0].events.slice(0, 3).map(e => e.note), ['c4', 'e4', 'g4'])
  assert.deepEqual(tracks[1].events.slice(0, 2).map(e => e.note), ['c4', 'd5'])
  assert.deepEqual(tracks[2].events.slice(0, 2).map(e => e.note), ['g4', 'a4'])
})

test('splits tuples before layering, uses the tempo on the result, and reports limited controls', () => {
  const { tracks, bpm, changes } = convert(`
    const split = register('split', (values, fn, pat) => fn(values))
    "60:0.25 62:0.75".split([0,1], x => note(x[0]).velocity(x[1]))
      .layer(x => x.s("sine"), x => x.transpose(12).s("triangle"))
      .cpm(240).gain(10).room(2)
  `)
  assert.equal(bpm, 120)
  assert.equal(tracks.length, 2)
  assert.deepEqual(tracks[0].events.slice(0, 2).map(e => e.velocity), [.25, .75])
  assert.equal(tracks[1].events[0].note, 'c5')
  assert.equal(tracks[0].events[1].start, 1 / 16)
  assert.equal(tracks[0].controls.gain?.value, 1.5)
  assert.ok(changes.some(s => s.includes('Limited .gain')))
  assert.ok(changes.some(s => s.includes('Limited .room')))
})

test('no script can extend the host, evaluate a mapper or select an inherited property', () => {
  for (const text of [
    'Pattern.prototype.foo = function () {}; s("bd")',
    'register("danger", x => fetch("x")); s("bd").danger()',
    's("bd").fmap(x => fetch("x"))',
    '"constructor".pick({a:s("bd")})',
    's("bd").layer(x=>x, x=>x["s"]("sd"))',
    's("bd").apply(x => { window.name = "oops"; return x })',
    's("bd").fast(128).fast(128)',
    's("bd").gain("<1!9999999>")',
    's("bd").pickRestart({get x(){ return s("hh") }})',
    's("bd").late(1e8)',
  ]) assert.throws(() => convertStrudel(text, 'test'), text)
})

test('a keyboard or MIDI demo produces static steps without connecting devices', () => {
  const song = convert(`
    navigator.requestMIDIAccess().then(devices => devices.open())
    register("mykeys", (key, pat) => pat)
    note("d4").mask("0".mykeys(50))
  `)
  assert.equal(song.tracks[0].events.length, 8)
  assert.ok(song.changes.some(change => change.includes('Skipped live MIDI')))
  assert.ok(song.changes.some(change => change.includes('gates open')))
})

test('reverses a long span at the original rate and handles fractional arrangement sections', () => {
  const p = convert('s("bd*8").fast(128).rev().slow(128)')
  assert.equal(p.tracks[0].events.length, 64)
  const sections = convert('arrange([.5, note(60)], [.5, note(61)])')
  assert.equal(sections.length, 1)
  assert.deepEqual(sections.tracks[0].events.map(e => e.start), [0, .5])
})
