/**
 * A media model's reference price: what one set request costs, so models of a
 * kind can be compared by one number, like a text model's per-token
 * reference_price. build.ts takes it from the first source that can price that
 * request: OpenRouter, then Vercel's AI Gateway, then Venice.
 *
 *   image  1 image at 1K (1024x1024), medium quality where quality changes the price
 *   video  per second of a 5 s clip at 720p with audio (the nearest length and
 *          resolution it offers)
 *   tts    per 1,000 characters
 *   music  per minute of audio, or per request when that's all it says
 *
 * A source that prices by the token needs the tokens a request makes. Where the
 * maker publishes them, they are here; else the model has charges but no
 * reference.
 */
import { PER_MILLION, type Charge, type Unit, type When } from './charges.ts'

export interface MediaReference {
  usd: number
  per: 'image' | 'second' | '1k characters' | 'minute' | 'request'
  /** The request priced, when the charges depend on it. */
  at?: When
  /** Rests on an estimate (say, how long 1,000 characters take to speak), not only on stated prices. */
  estimated?: true
}

type Req = Record<string, string | number | boolean>
type Qty = Partial<Record<Unit, number>>
/** Units a request may leave out without making the quote fail (add-ons, inputs). */
const OPTIONAL: ReadonlySet<Unit> = new Set(['request', 'input_token', 'input_image', 'input_second', 'input_megapixel', 'input_image_token'])

const norm = (k: string, v: unknown): [string, string] => {
  let s = String(v)
  if (k === 'size') {
    const m = s.match(/^(\d+)x(\d+)$/)
    if (m) s = ({ 512: '0.5K', 1024: '1K', 2048: '2K', 4096: '4K' } as Record<number, string>)[Math.max(+m[1]!, +m[2]!)] ?? s
    k = 'resolution'
  }
  return [k, k === 'resolution' ? s.toLowerCase() : s]
}

/**
 * What `req` costs under `cs`: per unit, the charge whose `when` it matches with
 * the most params, times the quantity, raised to any `minimum` that matches.
 * Undefined when a needed unit has no charge that matches, or a charged unit's
 * quantity is unknown.
 */
export function quote(cs: Charge[], raw: Req, qty: Qty): number | undefined {
  const req: Req = Object.fromEntries(Object.entries(raw).map(([k, v]) => (k === 'size' || k === 'resolution' ? norm(k, v) : [k, v])))
  const pick = (list: Charge[]) => {
    let best: Charge | undefined
    let bestN = -1
    for (const c of list) {
      const w = Object.entries(c.when ?? {}).map(([k, v]) => norm(k, v))
      const ok = w.every(([k, v]) =>
        k === 'duration_over' ? Number(req.duration ?? 0) > Number(v)
        : k === 'max_pixels' ? Number(req.pixels ?? 0) <= Number(v)
        : k === 'min_pixels' ? Number(req.pixels ?? 0) >= Number(v)
        : k in req && norm(k, req[k])[1] === v)
      if (ok && w.length > bestN) { best = c; bestN = w.length }
    }
    return best
  }
  let total = 0
  let used = false
  const floors: Charge[] = []
  for (const unit of new Set(cs.map((c) => c.unit))) {
    const best = pick(cs.filter((c) => c.unit === unit && !c.minimum))
    const floor = pick(cs.filter((c) => c.unit === unit && c.minimum))
    const q = qty[unit]
    if (floor && unit === 'request') floors.push(floor)
    if (!best) {
      if (q && !OPTIONAL.has(unit)) return undefined
      continue
    }
    if (!(unit in qty)) continue
    if (q === undefined || Number.isNaN(q)) return undefined
    if (!q) continue
    const n = Math.max(0, q - (best.included ?? 0))
    const usd = best.usd * n / (PER_MILLION.has(unit) ? 1e6 : 1)
    total += floor && unit !== 'request' ? Math.max(usd, floor.usd) : usd
    used = true
  }
  if (!used) return undefined
  for (const f of floors) total = Math.max(total, f.usd)
  return Number(total.toPrecision(6))
}

// ------------------------------------------------------------ published token counts

/**
 * Output tokens of one gpt-image image, from the calculator on OpenAI's image
 * generation guide (developers.openai.com/api/docs/guides/image-generation).
 */
export function gptImageTokens(model: 'gpt-image-2' | 'gpt-image-2.5' | 'gpt-image-2.6', width: number, height: number, quality: 'low' | 'medium' | 'high'): number {
  const tiers = { low: 16, medium: 24, high: 48 }
  const base = { 'gpt-image-2': { low: 16, medium: 48, high: 96 }, 'gpt-image-2.5': tiers, 'gpt-image-2.6': tiers }[model][quality]
  const long = Math.max(width, height), short = Math.min(width, height)
  const s = base / (long / short), fl = Math.floor(s)
  const d = s - fl === 0.5 ? fl + (fl % 2) : Math.round(s)
  const patches = (width >= height ? base : d) * (width >= height ? d : base)
  const t = Math.ceil(patches * (2e6 + width * height) / 4e6)
  return model === 'gpt-image-2.6' ? Math.ceil(t * { low: 4.2, medium: 3.3, high: 1 }[quality]) : t
}

/** Output tokens of one 1K image, as each model's entry on ai.google.dev/gemini-api/docs/pricing says. */
const googleImageTokens = (model: string) => (/gemini-2\.5-flash-image/.test(model) ? 1290 : 1120)

/** ByteDance bills Seedance video by tokens: width x height x fps x seconds / 1024, at 24 fps. */
const SEEDANCE_TOKENS_PER_SECOND: Record<string, number> = { '480p': 864 * 480 * 24 / 1024, '720p': 1280 * 720 * 24 / 1024, '1080p': 1920 * 1080 * 24 / 1024 }

/** Gemini TTS: audio is 25 tokens a second; 1,000 characters take about 67 s to say and are about 250 text tokens. */
const GEMINI_TTS = { input_token: 250, output_token: 25 * 67 }

// ------------------------------------------------------------ the reference request

const RESOLUTIONS = ['720p', '768p', '1080p', '480p', '540p', '512p', '360p']
const QUALITIES = ['medium', 'standard', 'auto', 'high', 'low']

function image(model: string, cs: Charge[]): MediaReference | undefined {
  const gpt = model.match(/^openai\/gpt-(?:5\.4-)?image-(2(?:\.5|\.6)?)(?:$|-)/)
  const google = /^google\/(gemini-.*image|gemini-nano-banana)/.test(model)
  const tokens = (q: string) => (gpt && ['low', 'medium', 'high'].includes(q) ? gptImageTokens(`gpt-image-${gpt[1]}` as 'gpt-image-2', 1024, 1024, q as 'medium') : google ? googleImageTokens(model) : undefined)
  const priced = cs.some((c) => c.when && 'quality' in c.when) || !!gpt
  for (const quality of QUALITIES) {
    const qty: Qty = { output_image: 1, output_megapixel: 1.048576, request: 1, output_image_token: tokens(quality) ?? NaN }
    const usd = quote(cs, { resolution: '1K', quality, pixels: 1048576 }, qty)
    if (usd !== undefined) return { usd, per: 'image', at: { resolution: '1K', ...(priced ? { quality } : {}) } }
  }
  return undefined
}

function video(model: string, cs: Charge[]): MediaReference | undefined {
  const tokens = /^bytedance\//.test(model)
  const offered = new Set(cs.flatMap((c) => (c.when?.resolution ? [String(c.when.resolution).toLowerCase()] : [])))
  // A price per job of a set length (a quote): the length nearest 5 s.
  const lengths = [...new Set(cs.flatMap((c) => (c.unit === 'request' && c.when?.duration !== undefined ? [Number(c.when.duration)] : [])))]
  const duration = lengths.sort((a, b) => Math.abs(a - 5) - Math.abs(b - 5) || a - b)[0] ?? 5
  for (const resolution of [...RESOLUTIONS.filter((r) => !offered.size || offered.has(r)), ...[...offered].sort()]) {
    const perSecond = tokens && SEEDANCE_TOKENS_PER_SECOND[resolution]
    const qty: Qty = { output_second: duration, request: 1, output_video_token: perSecond ? perSecond * duration : NaN }
    const usd = quote(cs, { resolution, duration, audio: true, video_input: false }, qty)
    if (usd !== undefined) return { usd: Number((usd / duration).toPrecision(6)), per: 'second', at: { ...(offered.size ? { resolution } : {}), duration } }
  }
  return undefined
}

function audio(model: string, cs: Charge[]): MediaReference | undefined {
  const units = new Set(cs.map((c) => c.unit))
  if (units.has('input_character')) {
    const usd = quote(cs, {}, { input_character: 1000 })
    return usd === undefined ? undefined : { usd, per: '1k characters' }
  }
  if (units.has('output_token') && /^google\/gemini-/.test(model)) {
    const usd = quote(cs, {}, GEMINI_TTS)
    return usd === undefined ? undefined : { usd, per: '1k characters', estimated: true }
  }
  if (units.size === 1 && units.has('request') && cs.length === 1 && !cs[0]!.when) return { usd: cs[0]!.usd, per: 'request' }
  const usd = quote(cs, { duration: 60 }, { output_second: 60, request: 1 })
  return usd === undefined ? undefined : { usd, per: 'minute' }
}

/** The reference request's price under one source's charges for the model, if they can price it. */
export function mediaReference(model: string, output: readonly string[], cs: Charge[]): MediaReference | undefined {
  if (output.includes('video')) return video(model, cs)
  if (output.includes('image')) return image(model, cs)
  if (output.includes('audio')) return audio(model, cs)
  return undefined
}
