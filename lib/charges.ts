/**
 * What a host charges for one native id, for models priced by the image,
 * second, character or request rather than only by the token: a list of
 * charges that add up. Each source states them its own way; the parsers here
 * turn each into the same shape.
 *
 * A request pays, for each unit it uses, the charge for that unit whose `when`
 * it matches with the most params (a charge with no `when` is the flat one).
 * A `minimum` charge is a lower bound, not added on top: on `request`, the
 * whole request costs at least that; on another unit, that unit does. A
 * `maximum` charge is the most the unit costs.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { Listed } from './hostsync.ts'
import { STATE_DIR } from './paths.ts'
import { byKey, writeIfChanged } from './rows.ts'

/**
 * Tokens and characters are per 1M, like text prices; everything else is per
 * one. `input_token` and `output_token` are text; an image's or a video's
 * tokens are billed apart, often at another rate.
 */
export const UNITS = ['output_image', 'input_image', 'output_megapixel', 'input_megapixel', 'output_second', 'input_second', 'input_character', 'input_token', 'output_token', 'input_image_token', 'output_image_token', 'output_video_token', 'request'] as const
export type Unit = (typeof UNITS)[number]
export const PER_MILLION: ReadonlySet<Unit> = new Set(['input_character', 'input_token', 'output_token', 'input_image_token', 'output_image_token', 'output_video_token'])

/**
 * The request params a charge depends on, as the host spells their values.
 * `duration` is a job of up to that many seconds, `duration_over` applies past
 * that many; `mode` is a host's own tier ("pro", "reference", "creative").
 */
export const WHEN: Record<string, 'string' | 'number' | 'boolean'> = {
  resolution: 'string', quality: 'string', size: 'string', style: 'string', mode: 'string', scale: 'string',
  audio: 'boolean', video_input: 'boolean', voice_control: 'boolean',
  duration: 'number', duration_over: 'number', max_pixels: 'number', min_pixels: 'number',
}
export type When = Record<string, string | number | boolean>

export interface Charge {
  unit: Unit
  usd: number
  when?: When
  /** The first this many are free (an edit's first input image). */
  included?: number
  /** A lower bound: a floor on the request, or the lowest price of a host that states no more. */
  minimum?: true
  /** An upper bound: the most the unit costs, at the host's priciest settings. */
  maximum?: true
}

export function chargeProblems(c: unknown): string[] {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return ['a charge is not an object']
  const x = c as Record<string, unknown>
  const p: string[] = []
  for (const k of Object.keys(x)) if (!['unit', 'usd', 'when', 'included', 'minimum', 'maximum'].includes(k)) p.push(`unknown field "${k}"`)
  if (!UNITS.includes(x.unit as Unit)) p.push(`unit ${JSON.stringify(x.unit)} is not one of ${UNITS.join(', ')}`)
  if (typeof x.usd !== 'number' || !Number.isFinite(x.usd) || x.usd < 0 || x.usd > 10_000) p.push(`usd ${JSON.stringify(x.usd)} is not a price`)
  if (x.included !== undefined && !(Number.isInteger(x.included) && (x.included as number) > 0)) p.push('included must be a positive whole number')
  if (x.minimum !== undefined && x.minimum !== true) p.push('minimum must be true or left out')
  if (x.maximum !== undefined && x.maximum !== true) p.push('maximum must be true or left out')
  if (x.minimum && x.maximum) p.push('a charge is a minimum or a maximum, not both')
  if (x.when !== undefined) {
    if (!x.when || typeof x.when !== 'object' || Array.isArray(x.when) || !Object.keys(x.when).length) p.push('when must be a non-empty object')
    else for (const [k, v] of Object.entries(x.when)) if (!(k in WHEN)) p.push(`when.${k} is not a known param`)
      else if (typeof v !== WHEN[k] || (typeof v === 'string' && !v.trim())) p.push(`when.${k} must be a ${WHEN[k]}`)
  }
  return p
}

// ---------------------------------------------------------------- building

const num = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN
  return Number.isFinite(n) && n >= 0 ? n : undefined
}
/** Rounded to 10 significant digits, so 0.0000117 * 1e6 is 11.7 and not 11.700000000000001. */
const round = (n: number) => Number(n.toPrecision(10))

function charge(unit: Unit, usd: unknown, when?: Record<string, string | number | boolean | undefined>, extra?: Partial<Charge>): Charge | undefined {
  const n = num(usd)
  if (n === undefined) return undefined
  const w = when && (Object.fromEntries(Object.entries(when).filter(([, v]) => v !== undefined && v !== '')) as When)
  return { unit, usd: round(n), ...(w && Object.keys(w).length ? { when: w } : {}), ...extra }
}
const done = (cs: (Charge | undefined)[]): Charge[] | undefined => {
  const out = cs.filter((c): c is Charge => !!c && !chargeProblems(c).length)
  return out.length ? sortCharges(out) : undefined
}

/** Stable order: by unit, then flat before conditional, then by `when`. */
export function sortCharges(cs: Charge[]): Charge[] {
  const key = (c: Charge) => `${UNITS.indexOf(c.unit).toString().padStart(2, '0')}${c.when ? 1 : 0}${JSON.stringify(c.when ?? {})}${c.maximum ? 1 : 0}`
  return [...cs].sort((a, b) => byKey(key(a), key(b)))
}

// ---------------------------------------------------------------- parsers

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : undefined)

/**
 * Venice's `model_spec.pricing` ({ usd, diem } per unit), by the entry's `type`.
 * Every image model lists the upscale endpoint's price too; that belongs to the
 * upscale model only. Text and embedding models are priced per token, which
 * build.ts handles per model (reference_price), so they get none here.
 */
export function veniceCharges(m: Listed): Charge[] | undefined {
  const p = obj(obj(m.model_spec)?.pricing)
  if (!p) return undefined
  const usd = (v: unknown) => obj(v)?.usd
  const type = String(m.type ?? '')
  const out: (Charge | undefined)[] = []
  const image = type === 'image' || type === 'inpaint' || type === 'upscale'
  if (image) {
    out.push(charge('output_image', usd(type === 'inpaint' ? p.inpaint : p.generation)))
    for (const [res, v] of Object.entries(obj(p.resolutions) ?? {})) out.push(charge('output_image', usd(v), { resolution: res }))
    for (const [res, q] of Object.entries(obj(p.quality) ?? {})) for (const [quality, v] of Object.entries(obj(q) ?? {})) out.push(charge('output_image', usd(v), { resolution: res, quality }))
    const inputs = obj(p.inputImages)
    if (inputs) out.push(charge('input_image', usd(inputs.additional), undefined, Number(inputs.included) > 0 ? { included: Number(inputs.included) } : {}))
    if (type === 'upscale') for (const [scale, v] of Object.entries(obj(p.upscale) ?? {})) out.push(charge('output_image', usd(v), { scale }))
  } else if (type === 'tts') out.push(charge('input_character', usd(p.input)))
  else if (/video/.test(type)) {
    // A range over resolution and length when the host gives one (Mordiem).
    const max = usd(p.per_video_second_max)
    out.push(charge('output_second', usd(p.per_video_second), undefined, max !== undefined ? { minimum: true } : {}))
    if (max !== undefined) out.push(charge('output_second', max, undefined, { maximum: true }))
  } else if (type === '3d') {
    out.push(charge('request', usd(p.generation)))
    for (const [mode, v] of Object.entries(obj(p.tiers) ?? {})) out.push(charge('request', usd(v), { mode }))
  } else if (type === 'text-to-audio') out.push(charge('output_second', (num(usd(p.per_audio_minute)) ?? NaN) / 60))
  else if (type === 'asr') out.push(charge('input_second', usd(p.per_audio_second)))
  else if (type === 'music') {
    out.push(charge('request', usd(p.generation)), charge('output_second', usd(p.per_second)))
    const k = num(usd(p.per_thousand_characters))
    if (k !== undefined) out.push(charge('input_character', k * 1000))
    for (const [sec, v] of Object.entries(obj(p.durations) ?? {})) out.push(charge('request', usd(v), { duration: Number(sec) }))
  }
  return done(out)
}

/** Vercel AI Gateway's `pricing` for media models: dollars per unit as strings, tokens and characters per one. */
export function vercelCharges(m: Listed): Charge[] | undefined {
  const type = String(m.type ?? '')
  if (!['image', 'video', 'speech', 'transcription'].includes(type)) return undefined
  const p = obj(m.pricing)
  if (!p) return undefined
  const perM = (v: unknown) => { const n = num(v); return n === undefined ? undefined : n * 1e6 }
  // An image model's output tokens are the image's (gpt-image's $30/1M); its input is the prompt's text.
  const out: (Charge | undefined)[] = [charge('input_token', perM(p.input)), charge(type === 'image' ? 'output_image_token' : 'output_token', perM(p.output))]
  if (type === 'image') {
    out.push(charge('output_image', p.image))
    for (const e of Array.isArray(p.image_dimension_quality_pricing) ? p.image_dimension_quality_pricing : []) {
      const x = obj(e) ?? {}
      // A tier is either named (size, quality, style, operation) or a pixel range.
      out.push(charge('output_image', x.cost, { size: x.size as string, quality: x.quality as string, style: x.style as string, mode: x.operation as string, max_pixels: num(x.max_pixels), min_pixels: num(x.min_pixels) }))
    }
  }
  if (type === 'speech') out.push(charge('input_character', perM(p.speech_input_character_cost)), charge('output_second', p.speech_output_cost_per_second))
  if (type === 'transcription') out.push(charge('input_second', p.transcription_duration_cost_per_second))
  if (type === 'video') {
    for (const e of Array.isArray(p.video_duration_pricing) ? p.video_duration_pricing : []) {
      const x = obj(e) ?? {}
      out.push(charge('output_second', x.cost_per_second, { resolution: x.resolution as string, mode: x.mode as string, audio: typeof x.audio === 'boolean' ? x.audio : undefined, voice_control: typeof x.voice_control === 'boolean' ? x.voice_control : undefined, duration_over: num(x.duration_over_seconds) }))
    }
    for (const t of Array.isArray(obj(p.video_token_pricing)?.tiers) ? (obj(p.video_token_pricing)!.tiers as unknown[]) : []) {
      const x = obj(t) ?? {}
      out.push(charge('output_video_token', obj(x.no_video_input)?.cost_per_million_tokens, { resolution: x.resolution as string, video_input: false }))
      out.push(charge('output_video_token', obj(x.with_video_input)?.cost_per_million_tokens, { resolution: x.resolution as string, video_input: true }))
    }
  }
  return done(out)
}

/**
 * WaveSpeed's list gives each model's lowest price per run in millionths of a
 * dollar, per run or per second of output, before its discount (`discount_rate` is the share paid, in percent);
 * what the params add is only on the model's page.
 */
export function wavespeedCharges(m: Listed): Charge[] | undefined {
  const base = num(m.min_price ?? m.base_price)
  const rate = num(m.discount_rate) ?? 100
  // Per second of what it makes, or of what it reads when it makes text ("speech-to-text").
  const unit = m.price_unit === 'run' ? 'request' : m.price_unit === 'second' ? (String(m.type).endsWith('-to-text') ? 'input_second' : 'output_second') : undefined
  if (base === undefined || !unit || rate <= 0 || rate > 100) return undefined
  return done([charge(unit, (base / 1e6) * (rate / 100), undefined, { minimum: true })])
}

const RES = /^(\d{3,4}p|\dk)(_hdr)?$/
/**
 * OpenRouter's video `pricing_skus`: a name per price, such as
 * "duration_seconds_with_audio_720p" or "cents_per_second_output_high_4k".
 * The name says the unit, then the conditions. A name it can't read leaves
 * the model unpriced rather than priced wrong.
 */
export function openrouterVideoCharges(skus: unknown): Charge[] | undefined {
  const s = obj(skus)
  if (!s || !Object.keys(s).length) return undefined
  const out: Charge[] = []
  for (const [name, v] of Object.entries(s)) {
    const c = videoSku(name, v)
    if (!c) return undefined
    out.push(c)
  }
  return done(out)
}

function videoSku(name: string, v: unknown): Charge | undefined {
  let rest = name
  let scale = 1
  if (rest.startsWith('cents_per_')) { scale = 0.01; rest = rest.slice('cents_per_'.length) }
  if (rest === 'minimum_cents_per_generation') return charge('request', (num(v) ?? NaN) / 100, undefined, { minimum: true })
  const units: [RegExp, Unit, number][] = [
    [/^(?:long_)?(?:reference_)?duration_seconds|^video_output_seconds?|^second_output|^second_reference|^second_video_continuation|^video_output_second/, 'output_second', 1],
    [/^(?:input_video_seconds|video_input_seconds)/, 'input_second', 1],
    [/^video_tokens/, 'output_video_token', 1e6],
    [/^(?:image_input|reference_input_images|reference_images)/, 'input_image', 1],
    [/^megapixel_second/, 'output_megapixel', 1],
  ]
  const u = units.find(([re]) => re.test(rest))
  if (!u) return undefined
  const head = rest.match(u[0])![0]
  const when: When = {}
  if (/^long_/.test(head)) when.mode = 'long'
  if (/reference/.test(head)) when.mode = when.mode ? `${when.mode}_reference` : 'reference'
  if (/continuation/.test(head)) when.mode = 'continuation'
  // megapixel_second is per megapixel-second of output: a megapixel for a second.
  if (u[1] === 'output_megapixel') return undefined
  for (const w of rest.slice(head.length).split('_').filter(Boolean).reduce<string[]>((a, w) => (w === 'hdr' && a.length ? [...a.slice(0, -1), `${a.at(-1)}_hdr`] : [...a, w]), [])) {
    if (RES.test(w)) when.resolution = w.replace(/k(_hdr)?$/, 'K$1')
    else if (w === 'with' || w === 'without' || w === 'input') continue
    else if (w === 'audio') when.audio = !/without_audio/.test(rest)
    else if (w === 'video') when.video_input = true
    else if (w === 'high' || w === 'low') when.quality = w
    else if (w === 'output') continue
    else return undefined
  }
  return charge(u[1], (num(v) ?? NaN) * scale * u[2], when)
}

/**
 * One OpenRouter image endpoint's `pricing`: [{ billable, unit, cost_usd, variant? }].
 * A variant is a tier: "1k", "low_2k" (quality and resolution) or a named one
 * ("high_resolution", "moodboards"). A reference or font input is an input of
 * that mode; an image's tokens are tokens.
 */
export function openrouterImageCharges(pricing: unknown): Charge[] | undefined {
  if (!Array.isArray(pricing) || !pricing.length) return undefined
  const out: Charge[] = []
  for (const e of pricing) {
    const x = obj(e) ?? {}
    const [side, kind] = String(x.billable ?? '').split('_') as [string, string?]
    if ((side !== 'input' && side !== 'output') || !kind || !['image', 'text', 'reference', 'font'].includes(kind)) return undefined
    const unit = x.unit === 'image' || x.unit === 'megapixel' ? (`${side}_${x.unit}` as Unit)
      : x.unit === 'token' ? (`${side}_${kind === 'text' ? '' : `${kind}_`}token` as Unit)
      : x.unit === 'request' ? 'request' : undefined
    if (!unit || !UNITS.includes(unit)) return undefined
    const when: When = {}
    if (kind === 'reference' || kind === 'font') when.mode = kind
    if (typeof x.variant === 'string' && x.variant) {
      const tier = x.variant.match(/^(?:(low|medium|high)_)?(\d+(?:\.\d+)?k|\d{3,4})$/i)
      if (tier) Object.assign(when, tier[1] ? { quality: tier[1] } : {}, { resolution: tier[2]!.toUpperCase() })
      else when.mode = when.mode ? `${when.mode}_${x.variant}` : x.variant
    }
    const c = charge(unit, PER_MILLION.has(unit) ? (num(x.cost_usd) ?? NaN) * 1e6 : x.cost_usd, when)
    if (!c) return undefined
    out.push(c)
  }
  return done(out)
}

// ---------------------------------------------------------------- files

/** host -> native id -> charges. */
export type ChargesFile = Record<string, Record<string, Charge[]>>
export type ChargesSource = 'hosts' | 'openrouter'
export const chargesFile = (source: ChargesSource) => path.join(STATE_DIR, `charges-${source}.json`)
export const readCharges = (source: ChargesSource): ChargesFile => (fs.existsSync(chargesFile(source)) ? (JSON.parse(fs.readFileSync(chargesFile(source), 'utf8')) as ChargesFile) : {})

/** One line per (host, id), so a diff shows which price changed. */
export function writeCharges(source: ChargesSource, f: ChargesFile) {
  const hosts = Object.keys(f).filter((h) => Object.keys(f[h]!).length).sort(byKey)
  const body = hosts.map((h) => ` ${JSON.stringify(h)}: {\n${Object.keys(f[h]!).sort(byKey).map((id) => `  ${JSON.stringify(id)}: ${JSON.stringify(sortCharges(f[h]![id]!))}`).join(',\n')}\n }`)
  writeIfChanged(chargesFile(source), `{\n${body.join(',\n')}\n}\n`)
}
