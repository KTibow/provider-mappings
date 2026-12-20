import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { HOSTS_DIR, ROOT, SOURCES, type Source } from './paths.ts'
import { byKey, readRowsText, type Row, type RowsFile } from './rows.ts'
import type { Conflict } from './state.ts'
import type { Matcher, Registry } from './models.ts'

/** Reads repo files either from the working tree or from a git revision. */
export interface Tree {
  list(dir: string): string[]
  read(file: string): string | null
}

export const workTree: Tree = {
  list(dir) {
    const abs = path.join(ROOT, dir)
    if (!fs.existsSync(abs)) return []
    return fs.readdirSync(abs, { recursive: true, withFileTypes: true })
      .filter((d) => d.isFile())
      .map((d) => path.relative(ROOT, path.join(d.parentPath, d.name)))
  },
  read(file) {
    const abs = path.join(ROOT, file)
    return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null
  },
}

export function gitTree(rev: string): Tree | null {
  try {
    execFileSync('git', ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`], { cwd: ROOT, stdio: 'pipe' })
  } catch {
    return null
  }
  return {
    list(dir) {
      const out = execFileSync('git', ['ls-tree', '-r', '--name-only', rev, '--', dir], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 })
      return out.split('\n').filter(Boolean)
    },
    read(file) {
      try {
        return execFileSync('git', ['show', `${rev}:${file}`], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 })
      } catch {
        return null
      }
    },
  }
}

/** host -> source -> parsed file */
export type HostFiles = Map<string, Map<Source, RowsFile>>

export interface LoadResult {
  files: HostFiles
  /** host -> native ids from hosts/<host>/served.txt. */
  served: Map<string, string[]>
  /** Files that did not parse or have schema errors. */
  problems: string[]
  /** Files under hosts/ that are not <host>/<source>.toml. */
  strays: string[]
}

export function loadHostFiles(tree: Tree = workTree): LoadResult {
  const files: HostFiles = new Map()
  const served = new Map<string, string[]>()
  const problems: string[] = []
  const strays: string[] = []
  const rel = path.relative(ROOT, HOSTS_DIR)
  for (const f of tree.list(rel).sort(byKey)) {
    const parts = path.relative(rel, f).split(path.sep)
    const source = parts[1]?.replace(/\.toml$/, '') as Source
    if (parts.length === 2 && parts[1] === 'served.txt') {
      const text = tree.read(f)
      if (text !== null) served.set(parts[0]!, readServedText(text, (x) => problems.push(`${f}: ${x}`)))
      continue
    }
    if (parts.length !== 2 || !parts[1]!.endsWith('.toml') || !SOURCES.includes(source)) {
      if (!parts.at(-1)!.startsWith('.')) strays.push(f)
      continue
    }
    const host = parts[0]!
    const text = tree.read(f)
    if (text === null) continue
    const p: string[] = []
    try {
      const rf = readRowsText(text, p, { requirePin: source !== 'manual' })
      if (!files.has(host)) files.set(host, new Map())
      files.get(host)!.set(source, rf)
    } catch (e) {
      p.push(String((e as Error).message).split('\n')[0]!)
    }
    problems.push(...p.map((x) => `${f}: ${x}`))
  }
  return { files, served, problems, strays }
}

/** served.txt: one native id per line; "#" lines are comments. */
export function readServedText(text: string, problem: (p: string) => void = () => {}): string[] {
  const ids = text.split('\n').filter((l) => l.trim() && !l.startsWith('#'))
  for (const id of ids) if (id !== id.trim()) problem(`${JSON.stringify(id)} has surrounding whitespace`)
  if (new Set(ids).size !== ids.length) problem('lists an id twice')
  return ids.map((i) => i.trim())
}

export function formatServed(header: string[], ids: Iterable<string>): string {
  return [...header.map((l) => (l ? `# ${l}` : '#')), ...[...new Set(ids)].sort(byKey)].join('\n') + '\n'
}

/**
 * The merged view: per host, per native id, the row from the highest-precedence
 * source, except that a newer checkpoint of the same model wins (see newest).
 */
export type MergedRow = Row & { source: Source; current?: string }
export interface Merged {
  rows: Map<string, Map<string, MergedRow>>
  conflicts: Conflict[]
}

/** A model's checkpoint date, YYYYMMDD, when known. */
export type DateOf = (model: string) => string | undefined

const DATE_SUFFIX = /-(\d{4}-\d{2}-\d{2}|\d{8}|\d{4})$/

/** The model id without its checkpoint date: "deepseek/deepseek-v4-pro-0813" -> "deepseek/deepseek-v4-pro". */
export const undated = (model: string) => model.replace(DATE_SUFFIX, '')

/**
 * Checkpoint dates from OpenRouter's permaslugs ("deepseek/deepseek-v4-pro" is
 * "…-20260423"), else from the id itself: "-2024-07-18", "-20240718", or "-0813"
 * with the year of the undated model's checkpoint. A four-digit suffix that is not
 * a month and day ("mistral-large-2407") is no date.
 */
export function catalogDates(catalog: Record<string, { permaslug?: string }>): DateOf {
  const own = (m: string) => catalog[m]?.permaslug?.match(/-(\d{8})$/)?.[1]
  return (model) => {
    if (own(model)) return own(model)
    const d = model.match(DATE_SUFFIX)?.[1]?.replace(/-/g, '')
    if (!d) return undefined
    if (d.length === 8) return d
    const [mm, dd] = [+d.slice(0, 2), +d.slice(2)]
    const year = own(undated(model))?.slice(0, 4)
    return year && mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31 ? year + d : undefined
  }
}

/**
 * Of the rows naming checkpoints of the same model as `top`, the newest. A host
 * that repoints an undated name moves forward, catalogs lag behind it, and serving
 * someone an older model by mistake is worse than a newer one. Rows whose date
 * isn't known don't count; when `top`'s isn't known, `top` stays.
 */
export function newest(top: MergedRow, rows: MergedRow[], dateOf: DateOf): MergedRow {
  const top_d = dateOf(top.model)
  if (!top_d) return top
  let best = top
  let best_d = top_d
  for (const r of rows) {
    if (r.model.startsWith('~') || undated(r.model) !== undated(top.model)) continue
    const d = dateOf(r.model)
    if (d && d > best_d) [best, best_d] = [r, d]
  }
  return best
}

export function merge(files: HostFiles, dateOf?: DateOf): Merged {
  const rows: Merged['rows'] = new Map()
  const conflicts: Conflict[] = []
  for (const host of [...files.keys()].sort(byKey)) {
    const bySource = files.get(host)!
    const ids = new Set<string>()
    for (const f of bySource.values()) for (const id of f.rows.keys()) ids.add(id)
    const out = new Map<string, MergedRow>()
    for (const id of [...ids].sort(byKey)) {
      const found = SOURCES.flatMap((s) => {
        const r = bySource.get(s)?.rows.get(id)
        return r ? [{ ...r, source: s }] : []
      })
      let top: MergedRow = found[0]!
      // A floating row ("deepseek-flash" -> "~deepseek/deepseek-flash-latest")
      // takes what it serves today from the highest lower source that names a
      // fixed model for the same id (OpenRouter, models.dev), or a newer
      // checkpoint of it another names. That is not a disagreement, so it is not
      // a conflict.
      if (top.pin === 'floating') {
        const fixed = found.slice(1).filter((r) => !r.model.startsWith('~'))
        const now = fixed[0] && (dateOf ? newest(fixed[0], fixed, dateOf) : fixed[0]).model
        if (now) top.current = now
      } else if (dateOf && top.source !== 'manual') {
        // A person's row is never overruled.
        const pick = newest(top, found, dateOf)
        if (pick !== top) top = { ...top, model: pick.model, source: pick.source }
      }
      out.set(id, top)
      const others = found.filter((r) => r.source !== top.source && r.model !== top.model && r.model !== top.current)
      if (others.length) conflicts.push({ host, id, chosen: { source: top.source, model: top.model, ...(top.source !== found[0]!.source ? { note: 'newest checkpoint' } : {}) }, others: others.map((o) => ({ source: o.source, model: o.model })) })
    }
    if (out.size) rows.set(host, out)
  }
  return { rows, conflicts }
}

/**
 * For one host: native id -> the host's main id for the same model, for every id
 * that is a variant of another. "alibaba/deepseek-v4-pro" (one upstream),
 * "claude-opus-4-5:thinking", "eu.amazon.nova-lite-v1:0" (one region) and
 * "gpt-5-2025-08-07" (a snapshot) each spell out a plainer id the host also has
 * ("deepseek-v4-pro", "claude-opus-4-5", "amazon.nova-lite-v1:0", "gpt-5") and add
 * something. Nothing is guessed from the id alone: an id is a variant only when
 * the plainer one is there, for the same model, free tier and mode. Of two
 * spellings of the same words ("claude-opus-4.6", "anthropic/claude-opus-4-6")
 * the shorter is the main one.
 *
 * A reasoning switch is the exception: models reason by default, so beside
 * "claude-opus-4-5:thinking" the plain "claude-opus-4-5" is the variant, the one
 * that may run with reasoning off, and the switched-on id is the main one.
 *
 * Ids left out are main. A model has several when the host has no id of its own
 * for it, only one per upstream ("orcarouter/…", "vercel-ai-gateway/…").
 *
 * `filed` is what the host itself says: native id -> its own id that one is filed
 * under ("ds/deepseek-flash" under "deepseek-v4.1-flash"). It counts for an id the
 * words leave main, when the id it names is there for the same model, free tier and mode.
 */
export function mainIds(rows: Map<string, Row>, reg: Registry, filed: Record<string, string> = {}): Map<string, string> {
  // The model's own vendor in front is no filter ("deepseek/deepseek-v3.2" is
  // "deepseek-v3.2"), and neither is lowrouter's "auto/…" (any upstream).
  // An id's words, and whether it switches reasoning on ("…:thinking",
  // "…-reasoning"; not when that word is part of the model's own name).
  type Id = { id: string; words: string[]; on: boolean }
  const read = (id: string, model: string): Id => {
    const vendor = model.replace(/^~/, '').split('/')[0]
    let rest = id.toLowerCase()
    for (let i = rest.indexOf('/'); i > 0; i = rest.indexOf('/')) {
      const lead = rest.slice(0, i)
      if (lead !== 'auto' && reg.vendorSpelling().get(lead.replace(/[^a-z0-9]/g, '')) !== vendor) break
      rest = rest.slice(i + 1)
    }
    const own = new Set(model.toLowerCase().split(/[^a-z0-9]+/))
    const all = rest.split(/[^a-z0-9]+/).filter(Boolean)
    const words = all.filter((w) => !((w === 'thinking' || w === 'reasoning') && !own.has(w)))
    return { id, words, on: words.length < all.length }
  }
  const inside = (a: string[], b: string[]) => a.length <= b.length && b.some((_, i) => i + a.length <= b.length && a.every((w, j) => w === b[i + j]))
  // Fewer words, then reasoning on, then the shorter spelling, then a slug before a display name ("DeepSeek V4 Flash").
  const named = (id: string) => Number(/[A-Z ]/.test(id))
  const plainer = (a: Id, b: Id) => a.words.length - b.words.length || Number(b.on) - Number(a.on) || a.id.length - b.id.length || named(a.id) - named(b.id) || byKey(a.id, b.id)
  const groups = new Map<string, Id[]>()
  for (const [id, r] of rows) {
    const k = `${r.model}\0${r.free ? 1 : 0}\0${r.mode ?? ''}\0${r.operation ?? ''}`
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k)!.push(read(id, r.model))
  }
  const out = new Map<string, string>()
  for (const ids of groups.values())
    for (const x of ids) {
      const main = ids.filter((m) => inside(m.words, x.words)).sort(plainer)[0]!
      if (main.id !== x.id) out.set(x.id, main.id)
    }
  const key = (r: Row) => `${r.model}\0${r.free ? 1 : 0}\0${r.mode ?? ''}\0${r.operation ?? ''}`
  for (const [id, g] of Object.entries(filed)) {
    const r = rows.get(id), gr = rows.get(g)
    if (r && gr && id !== g && !out.has(id) && key(r) === key(gr)) { const to = out.get(g) ?? g; if (to !== id) out.set(id, to) }
  }
  return out
}

/**
 * True when the model id ends in a checkpoint date the native id doesn't name:
 * that host resolves an undated name ("deepseek-r1") to one checkpoint
 * ("deepseek-r1-0528"), and another host may resolve it to a different one.
 */
export function undatedAlias(nativeId: string, model: string): boolean {
  const d = model.match(/-(\d{4}(?:\d{2}){0,2})$/)
  return !!d && !nativeId.replace(/\D/g, '').includes(d[1]!)
}

/**
 * An id specific enough to mean the same model on every host. A short
 * digit-free word ("flux": Deepgram's speech model, phase's ClarityAI image
 * editor) names different models on different hosts.
 */
const specificId = (id: string) => (/\d/.test(id) ? id.length >= 4 : id.length >= 8)

/**
 * Native ids people or OpenRouter already mapped on any host are strong
 * evidence for the same id elsewhere. Only these two sources, so one heuristic
 * match can never vouch for the next.
 */
export function addRowEvidence(matcher: Matcher, files: HostFiles) {
  for (const byHost of files.values()) {
    for (const src of ['manual', 'openrouter'] as const)
      for (const [id, r] of byHost.get(src)?.rows ?? []) if (r.pin === 'pinned' && specificId(id) && !undatedAlias(id, r.model)) matcher.addExact(id, r.model)
    // Model ids people or OpenRouter use are known model ids. Not ids from sync or
    // models.dev rows: a wrong id there would otherwise vouch for itself next run.
    for (const src of ['manual', 'openrouter'] as const) for (const r of byHost.get(src)?.rows.values() ?? []) matcher.add(r.model, r.model)
  }
}
