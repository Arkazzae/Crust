// The pinned Strudel packages ship JavaScript. Describe the subset used here.
declare module '@strudel/tonal' {}
declare module '@strudel/core' {
  export interface Hap {
    whole: { begin: number }
    duration: number
    hasOnset(): boolean
    withValue(change: (value: Hap['value']) => object | number): Hap
    value: { note: string, s: string, n?: number, layer?: string, cutoff?: number, orbit: number } &
      Partial<Record<import('../project/read.ts').Parameter | 'resonance' | 'hcutoff' | 'velocity', number>>
  }
  export interface State { span: { begin: number, end: number } }
  export type Pattern = {
    query(state: State): Hap[]
    queryArc(start: number, end: number, options?: { propagateExceptions: boolean }): Hap[]
    withHap(change: (hap: Hap) => Hap): Pattern
    floor(): Pattern
    mod(divisor: number): Pattern
    range(from: number, to: number): Pattern
    rangex(from: number, to: number): Pattern
    scale(scale: Pattern): Pattern
    transpose(amount: Pattern): Pattern
    scaleTranspose(amount: Pattern): Pattern
    rootNotes(octave: Pattern): Pattern
    voicing(): Pattern
    restart(steps: Pattern): Pattern
    arp(steps: Pattern): Pattern
    echo(times: number, interval: number, feedback: number): Pattern
    degradeBy(amount: number): Pattern
    filterValues(test: (value: unknown) => boolean): Pattern
    fmap(map: (value: unknown) => unknown): Pattern
    innerJoin(): Pattern
    outerJoin(): Pattern
    restartJoin(): Pattern
    div(value: Pattern): Pattern
    rev(): Pattern
    palindrome(): Pattern
    struct(steps: Pattern): Pattern
    mask(steps: Pattern): Pattern
    euclid(pulses: number, steps: number): Pattern
    euclidRot(pulses: number, steps: number, rotation: number): Pattern
    add(value: Pattern): Pattern
    sub(value: Pattern): Pattern
    mul(value: Pattern): Pattern
    ply(count: number): Pattern
    segment(count: number): Pattern
    early(offset: number | Pattern): Pattern
    late(offset: number | Pattern): Pattern
    /** Query each cycle on its own. */
    splitQueries(): Pattern
    s(synth: string | Pattern): Pattern
    velocity(levels: Pattern | number): Pattern
    withValue(change: (value: Hap['value']) => object): Pattern
  } & Record<import('../project/read.ts').Parameter, (value: number | Pattern) => Pattern>
  export const Pattern: new (query: (state: State) => Hap[]) => Pattern
  export const rand2: Pattern
  export const cosine: Pattern
  export const time: Pattern
  export const sine: Pattern
  export const saw: Pattern
  export const tri: Pattern
  export const square: Pattern
  export const rand: Pattern
  export const perlin: Pattern
  export const silence: Pattern
  export function timeCat(...sections: [number, Pattern][]): Pattern
  export function irand(count: number): Pattern
  export function pure(value: number | string | (number | string)[]): Pattern
  export function slowcat(...patterns: Pattern[]): Pattern
  export function fastcat(...patterns: Pattern[]): Pattern
  export function arrange(...sections: [number, Pattern][]): Pattern
  export function run(count: number): Pattern
  export function isControlName(name: string): boolean
  export const controls: Record<string, (value: Pattern | undefined, target?: Pattern) => Pattern>
  export function note(pattern: Pattern | number): Pattern
  export function stack(...patterns: Pattern[]): Pattern
  export function createClock(getTime: () => number,
    callback: (phase: number, duration: number, tick: number, time: number) => void,
    duration: number, interval: number, overlap: number,
    setInterval: (run: () => void, ms: number) => unknown, clearInterval: (id: unknown) => void,
  ): { start(): void, stop(): void, getPhase(): number }
  export class Cyclist {
    constructor(config: {
      getTime(): number
      interval: number
      latency: number
      onSchedule(event: Hap, time: number, cps: number): void
      onError(error: unknown): void
      setInterval?(run: () => void, ms: number): ReturnType<typeof setInterval>
    })
    /** The clock calls the function it was made with. Only now() reads this one. */
    getTime: () => number
    /** The time of the next notes to schedule, or 0 while stopped. */
    clock: { getPhase(): number }
    now(): number
    start(): Promise<void>
    stop(): void
    setCps(cps: number): void
    setPattern(pattern: Pattern): Promise<void>
  }
}
declare module '@strudel/mini' {
  export function mini2ast(code: string): unknown
  export function patternifyAST(tree: unknown, code: string, visit?: undefined, offset?: number): import('@strudel/core').Pattern
  export function mini(notes: string): import('@strudel/core').Pattern
}
interface BaseAudioContext {
  /** SuperDough adds this. */
  createReverb(duration?: number): import('@strudel/webaudio').Reverb
}
declare module '@strudel/webaudio' {
  export function getAudioContext(): AudioContext
  export function initAudio(options: { maxPolyphony: number }): Promise<void>
  export function setAudioContext(context: BaseAudioContext | null): BaseAudioContext | null
  export function setSuperdoughAudioController(controller: null): null
  export function superdough(value: object, time: number, duration: number, cps: number, cycle: number): Promise<void>
  export function registerSynthSounds(): void
  export type Reverb = ConvolverNode & { duration: number, generate(duration?: number): void }
  export type Orbit = {
    output: GainNode
    summingNode: AudioNode
    reverbNode?: Reverb
    delayNode?: AudioNode & { delayTime: AudioParam, feedback: AudioParam }
  }
  export function getSuperdoughAudioController(): {
    output: { destinationGain: GainNode, connectToDestination(node: AudioNode): void }
    getOrbit(orbit: number): Orbit
    nodes: Record<string, Orbit>
  }
  export function resetGlobalEffects(): void
  export function samples(map: object, base: string): Promise<void>
  export function loadBuffer(url: string, context: BaseAudioContext, sound?: string): Promise<AudioBuffer>
  export function webaudioOutput(event: import('@strudel/core').Hap, time: number, cps: number): Promise<void>
  export function setMaxPolyphony(polyphony: number): void
  export type SoundHandle = { node: AudioNode, nodes?: object, stop?(time: number): void }
  export type Trigger = (time: number, value: Record<string, unknown>, onended: () => void, cps: number) =>
    Promise<SoundHandle | undefined> | SoundHandle | undefined
  export function registerSound(key: string, onTrigger: Trigger, data?: object): void
  export function getSound(name: string): { onTrigger: Trigger, data: { type?: string } } | undefined
}

// Used by a test that checks the Inspector's envelope against SuperDough's own.
declare module 'superdough/helpers.mjs' {
  export function getADSRValues(params: readonly (number | undefined)[], curve?: string, defaults?: number[]): number[]
}
