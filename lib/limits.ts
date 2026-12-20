/**
 * How many tokens a host takes in one request (`context`) and writes in one
 * reply (`max_output`), as each source states them for each (host, native id).
 * The host sync reads them from the host's own list, the OpenRouter sync from
 * its endpoints, the models.dev sync from each provider's `limit`. The build
 * takes them in that order, field by field. Max output is often a number the
 * host made up (some state the whole context), but requests are capped by it.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { Listed } from './hostsync.ts'
import { STATE_DIR } from './paths.ts'
import { byKey, writeIfChanged } from './rows.ts'

export interface Limits {
  context?: number
  max_output?: number
}
/** host -> native id -> limits. */
export type LimitsFile = Record<string, Record<string, Limits>>
export type LimitsSource = 'hosts' | 'openrouter' | 'modelsdev'

/** A token count: a whole number from 1 to a billion, or a string of one. */
export function tokens(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*\d+\s*$/.test(v) ? Number(v) : NaN
  return Number.isInteger(n) && n >= 1 && n <= 1e9 ? n : undefined
}

export function limits(context: unknown, maxOutput: unknown): Limits | undefined {
  const c = tokens(context)
  const o = tokens(maxOutput)
  return c || o ? { ...(c ? { context: c } : {}), ...(o ? { max_output: o } : {}) } : undefined
}

const at = (m: unknown, p: string): unknown => p.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), m)
const first = (m: Listed, paths: string[]): unknown => paths.map((p) => at(m, p)).find((v) => tokens(v) !== undefined)

// The spellings host lists use, most specific first. `max_input_tokens` is
// what a prompt may hold, which is what `context` is for here.
const CONTEXT = ['context_length', 'context_window', 'max_model_len', 'context_size', 'contextLength', 'top_provider.context_length', 'limit.context', 'metadata.context_length', 'model_spec.availableContextTokens', 'info.contextLength', 'wafer.context_length', 'max_input_tokens']
const MAX_OUTPUT = ['max_output_tokens', 'max_completion_tokens', 'max_output_length', 'max_output', 'top_provider.max_completion_tokens', 'limit.output', 'model_spec.maxCompletionTokens', 'info.outputMax', 'wafer.max_output_tokens', 'metadata.max_tokens', 'max_tokens']

/** What a host's list entry says about its limits. */
export const listedLimits = (m: Listed): Limits | undefined => limits(first(m, CONTEXT), first(m, MAX_OUTPUT))

export const limitsFile = (source: LimitsSource) => path.join(STATE_DIR, `limits-${source}.json`)
export const readLimits = (source: LimitsSource): LimitsFile => (fs.existsSync(limitsFile(source)) ? (JSON.parse(fs.readFileSync(limitsFile(source), 'utf8')) as LimitsFile) : {})

/** One line per (host, id), so a diff shows which limit changed. */
export function writeLimits(source: LimitsSource, l: LimitsFile) {
  const hosts = Object.keys(l).filter((h) => Object.keys(l[h]!).length).sort(byKey)
  const line = (x: Limits) => JSON.stringify({ ...(x.context ? { context: x.context } : {}), ...(x.max_output ? { max_output: x.max_output } : {}) })
  const body = hosts.map((h) => ` ${JSON.stringify(h)}: {\n${Object.keys(l[h]!).sort(byKey).map((id) => `  ${JSON.stringify(id)}: ${line(l[h]![id]!)}`).join(',\n')}\n }`)
  writeIfChanged(limitsFile(source), `{\n${body.join(',\n')}\n}\n`)
}

/** Every source's word for (host, id), field by field: the host's list, then OpenRouter, then models.dev. */
export function mergeLimits(files: LimitsFile[]): (host: string, id: string) => Limits | undefined {
  return (host, id) => {
    let out: Limits | undefined
    for (const f of files) {
      const l = f[host]?.[id]
      if (!l) continue
      out = { ...l, ...out }
    }
    return out
  }
}

/**
 * What most hosts say, each host once: the context the most hosts state, then
 * the max output the most of those hosts state (a host that states another
 * context, or none, is describing another build). The smaller value wins a tie: a request
 * that fits it fits on more of those hosts.
 */
export function voteLimits(claims: Limits[]): Limits | undefined {
  const pick = (vs: (number | undefined)[]) => {
    const count = new Map<number, number>()
    for (const v of vs) if (v) count.set(v, (count.get(v) ?? 0) + 1)
    let best: number | undefined
    for (const [v, n] of count) if (best === undefined || n > count.get(best)! || (n === count.get(best) && v < best)) best = v
    return best
  }
  const context = pick(claims.map((c) => c.context))
  return limits(context, pick(claims.filter((c) => c.context === context).map((c) => c.max_output)))
}
