/**
 * Merge every hosts/<host>/<source>.toml into dist/:
 *   model-hosts.json  { "<host>": { "<native id>": { model, pin, current?, quant?, free?, mode?, operation?, main?, context?, max_output? } } }
 *   unmapped.json     { "<host>": { "<native id>": ["<source>", ...] } }
 *   conflicts.json    [{ host, id, chosen: { source, model }, others: [...] }]
 *   needs-review.json [{ host, id, model, reason, source }]
 *   models.json       { "<model id>": { short?, name?, permaslug?, floating?, source, aliases?, surplus_legacy?, hosts } }
 *   hosts.json        { "<host>": { rows, models, sources, list?, mirrors? } }
 *   surplus-legacy-ids.json  { "<legacy Surplus id>": "<model id>" }   (from model-aliases.toml; backcompat)
 * A model id is an OpenRouter model id (see lib/models.ts).
 * Precedence per (host, native id): manual > sync > openrouter > modelsdev.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { Registry, readCatalogFile, type Catalog } from './lib/models.ts'
import { loadAliases, resolveHost } from './lib/host.ts'
import { DIST_DIR, ROOT, SOURCES, SPEEDS_FILE, STATE_DIR, isMain } from './lib/paths.ts'
import { byKey, readRowsFile, stableJson } from './lib/rows.ts'
import { allClaims, readLists, readPrices, readReports, readState, type Conflict, type PriceRef } from './lib/state.ts'
import { decode, modalities, operationModalities, vote, type Modalities } from './lib/modalities.ts'
import hostConfig from './sync/host-config.ts'
import { resellers } from './lib/resellers.ts'
import { mergeLimits, readLimits, voteLimits, type Limits } from './lib/limits.ts'
import { readCharges, type Charge } from './lib/charges.ts'
import { mediaReference, type MediaReference } from './lib/reference.ts'
import { catalogDates, loadHostFiles, mainIds, merge, type HostFiles } from './lib/store.ts'

export interface BuildOutput {
  modelHosts: Record<string, Record<string, { model: string; pin: string; current?: string; quant?: string; free?: true; mode?: string; operation?: string; main?: string } & Limits>>
  unmapped: Record<string, Record<string, string[]>>
  conflicts: Conflict[]
  needsReview: { host: string; id: string; model: string; reason: string; source: string }[]
  models: Record<string, ModelEntry>
  surplusLegacy: Record<string, string>
  /** Short names more than one model has (those models get no `short`). */
  shortCollisions: string[]
  hosts: Record<string, HostEntry>
}

export type MediaPriceRef = MediaReference & { charges: Charge[]; from: 'openrouter' | 'vercel' | 'venice'; host: string; id: string }

export interface HostEntry {
  rows: number
  models: number
  /** Where the rows come from ("sync", "openrouter", ...), most rows first. */
  sources: string[]
  /** The keyless list the host sync reads, when there is one. */
  list?: string
  /**
   * The host resells another host: most of its ids are that host's ids, mapped
   * the same way, and it serves a large part of that host's models.
   * `coverage` is the share of the upstream's models it serves; for a mirror
   * without a list of its own, `not_upstream` lists ids it routes that the
   * upstream's list doesn't have (often dead routes).
   * Also regional endpoints of one API ("api.eu.mistral.ai").
   */
  mirrors?: { of: string; coverage: number; not_upstream?: string[] }
  /**
   * The host resells other providers' models rather than serving them itself
   * (lib/resellers.ts). It only gets a model's `cheapest` price when it is
   * strictly cheaper than every host that serves the model.
   */
  resells?: true
  /** Ids any source maps here (by hand, served.txt, OpenRouter, models.dev) that the host's own list doesn't have: likely dead routes. */
  not_listed?: string[]
}

/** A mirror: this share of its rows match the upstream's exactly... */
const MIRROR_SHARE = 0.75
/** ...and it serves this share of the upstream's models. */
const MIRROR_COVERAGE = 0.5

export interface ModelEntry {
  /** The id without its vendor ("kimi-k3"): what a catalog that drops the vendor lists it as. Absent if two models share it. */
  short?: string
  name?: string
  /** OpenRouter's permaslug: the checkpoint currently behind this id. */
  permaslug?: string
  /** Date OpenRouter stopped listing it; the model is still served elsewhere. */
  delisted?: string
  /** A moving alias (OpenRouter "~…-latest"). */
  floating?: true
  /** Where the id comes from: "openrouter", "model-aliases.toml", or the row sources that use it. */
  source: string
  /** Other names that resolve to this id: renamed ids and model-aliases.toml aliases (not `short`). */
  aliases?: string[]
  /** Legacy Surplus Intelligence ids (backcompat), from model-aliases.toml. */
  surplus_legacy?: string[]
  /** Input and output modalities, as OpenRouter lists them (e.g. ["text","image"] -> ["text"]). */
  input?: string[]
  output?: string[]
  /**
   * What to measure a discount against. A text model's is in USD per 1M tokens:
   * the price on the maker's own API ("official"), else OpenRouter's listed price
   * ("openrouter"), else the lowest any models.dev provider lists ("cheapest").
   * A media model's (one with `per`) is one route's whole price list (`charges`,
   * see lib/charges.ts), OpenRouter's, else Vercel AI Gateway's, else Venice's,
   * for the model's default operation, with what the reference request costs under
   * it (`usd` per `per`; lib/reference.ts). `host` and `id` say which route charges it.
   */
  reference_price?: (PriceRef & { from: 'official' | 'openrouter' | 'cheapest' }) | MediaPriceRef
  /**
   * Tokens a request may hold, and a reply may have: what the maker's own API
   * says (the `official` price's row), else OpenRouter's. Each host's own are
   * on its rows in model-hosts.json.
   */
  context?: number
  max_output?: number
  /** Hosts with at least one row for it. */
  hosts: number
}

export const readCatalog = readCatalogFile

export const SCHEMA_VERSION = 1

export function build(files: HostFiles): BuildOutput {
  const aliases = loadAliases()
  const { rows, conflicts } = merge(files, catalogDates(readCatalog()))
  // Rows written before OpenRouter renamed a model (or before model-aliases.toml
  // merged two ids) are published under the current id.
  const current = Registry.load(readCatalog())
  for (const m of rows.values())
    for (const r of m.values()) {
      r.model = current.explicit(r.model) ?? r.model
      if (r.current) r.current = current.explicit(r.current) ?? r.current
    }

  const modelHosts: BuildOutput['modelHosts'] = {}
  const groups = readState('hosts').groups ?? {}
  for (const [host, m] of rows) {
    const out: BuildOutput['modelHosts'][string] = {}
    // Which ids are variants of another id the host has for the same model.
    const main = mainIds(m, current, groups[host])
    for (const [id, r] of m) out[id] = { model: r.model, pin: r.pin, ...(r.current ? { current: r.current } : {}), ...(r.quant ? { quant: r.quant } : {}), ...(r.free ? { free: true as const } : {}), ...(r.mode ? { mode: r.mode } : {}), ...(r.operation ? { operation: r.operation } : {}), ...(main.has(id) ? { main: main.get(id)! } : {}) }
    modelHosts[host] = out
  }

  const unmapped: BuildOutput['unmapped'] = {}
  for (const source of ['hosts', 'modelsdev'])
    for (const [h, ids] of Object.entries(readState(source).unmapped)) {
      const host = resolveHost(aliases, h)
      for (const id of ids) {
        if (modelHosts[host]?.[id]) continue // someone mapped it (e.g. manual.toml)
        ;((unmapped[host] ??= {})[id] ??= []).push(source)
      }
    }

  // A sync's own conflict (several OpenRouter models list one id) is settled once a
  // person maps the id.
  for (const source of ['openrouter', 'modelsdev']) conflicts.push(...readState(source).conflicts.filter((c) => rows.get(c.host)?.get(c.id)?.source !== 'manual'))
  conflicts.sort((a, b) => byKey(a.host, b.host) || byKey(a.id, b.id))

  const needsReview: BuildOutput['needsReview'] = []
  for (const [host, bySource] of files)
    for (const s of SOURCES)
      for (const [id, r] of bySource.get(s)?.review ?? [])
        if (!modelHosts[host]?.[id]) needsReview.push({ host, id, model: r.model, reason: r.reason, source: s })

  // models.json: every model id we know, with every other name for it.
  const used = new Map<string, Set<string>>() // model id -> hosts
  const usedBy = new Map<string, Set<string>>() // model id -> sources
  for (const [host, m] of rows)
    for (const r of m.values()) {
      if (!used.has(r.model)) used.set(r.model, new Set())
      used.get(r.model)!.add(host)
      if (!usedBy.has(r.model)) usedBy.set(r.model, new Set())
      usedBy.get(r.model)!.add(r.source)
    }
  const reg = Registry.load(readCatalog(), undefined, used.keys())
  const aliasMap = reg.aliasesOf()
  const prices = readPrices()
  const limitsOf = mergeLimits((['hosts', 'openrouter', 'modelsdev'] as const).map(readLimits))
  // What a model takes and returns: OpenRouter's word, else what most hosts that
  // serve it say (a host's own list over its models.dev entry). A host's ids for
  // the model's operations add what those take: image-to-video takes an image,
  // whatever a host's list says ("text>video" is a list's default).
  const claims = allClaims()
  const ops = new Map<string, Set<string>>()
  for (const m of rows.values()) for (const r of m.values()) if (r.operation) ops.set(r.model, new Set([...(ops.get(r.model) ?? []), r.operation]))
  const modalitiesOf = (id: string): Modalities | undefined => {
    const c = reg.catalog[id]
    if (reg.describes(id)) return modalities(c!.input, c!.output ?? []) ?? { input: c!.input!, output: [] }
    const voted = vote(Object.values(claims[id] ?? {}).map(decode))
    if (!voted) return undefined
    const input = [...voted.input, ...[...(ops.get(id) ?? [])].flatMap((op) => operationModalities(op, voted.output)?.input ?? [])]
    return { input: [...new Set(input)].sort(), output: voted.output }
  }
  // Each host's limits for each model it serves, for models whose maker's API and
  // OpenRouter state none.
  const hostLimits = new Map<string, Map<string, Limits>>()
  for (const [host, m] of Object.entries(modelHosts))
    for (const [id, r] of Object.entries(m)) {
      const l = limitsOf(host, id)
      if (!l) continue
      if (!hostLimits.has(r.model)) hostLimits.set(r.model, new Map())
      const per = hostLimits.get(r.model)!
      per.set(host, { ...l, ...per.get(host) })
    }
  // A media model's reference price: the first source whose route for the model's
  // default operation (a row with no `operation`, unless the model has no such row
  // anywhere) can price the reference request. Each host's plain id first.
  const charges = { ...readCharges('hosts'), ...readCharges('openrouter') }
  const MEDIA_SOURCES = [['openrouter', 'openrouter.ai'], ['vercel', 'ai-gateway.vercel.sh'], ['venice', 'api.venice.ai']] as const
  const routesOf = new Map<string, [string, string, (typeof modelHosts)[string][string]][]>()
  for (const [host, m] of Object.entries(modelHosts)) for (const [nid, r] of Object.entries(m)) if (!r.free && !r.mode) {
    if (!routesOf.has(r.model)) routesOf.set(r.model, [])
    routesOf.get(r.model)!.push([host, nid, r])
  }
  const mediaPriceOf = (id: string, output: string[]): MediaPriceRef | undefined => {
    if (!output.some((o) => ['image', 'video', 'audio'].includes(o))) return undefined
    const routes = routesOf.get(id) ?? []
    const plain = routes.some(([, , r]) => !r.operation)
    for (const [from, host] of MEDIA_SOURCES)
      for (const [, nid, r] of routes.filter(([h, , r]) => h === host && !!r.operation !== plain).sort(([, a, x], [, b, y]) => Number(!!x.main) - Number(!!y.main) || byKey(a, b))) {
        const cs = charges[host]?.[nid]
        const ref = cs && mediaReference(id, output, cs)
        if (ref) return { ...ref, charges: cs, from, host, id: nid }
      }
    return undefined
  }
  const models: Record<string, ModelEntry> = {}
  const surplusLegacy: Record<string, string> = {}
  const nameOf = (id: string): string | undefined => reg.declared.get(id)?.name ?? reg.catalog[id]?.name
  for (const id of reg.ids()) {
    const c = reg.catalog[id]
    const d = reg.declared.get(id)
    const e: ModelEntry = { source: reg.catalog[id] ? 'openrouter' : reg.declared.has(id) ? 'model-aliases.toml' : [...(usedBy.get(id) ?? [])].sort().join(','), hosts: used.get(id)?.size ?? 0 }
    const short = reg.shortOf(id)
    if (short) e.short = short
    const name = nameOf(id)
    if (name) e.name = name
    if (c?.permaslug) e.permaslug = c.permaslug
    if (c?.delisted) e.delisted = c.delisted
    if (c?.floating || id.startsWith('~')) e.floating = true
    const io = modalitiesOf(id)
    if (io?.input.length) e.input = io.input
    if (io?.output.length) e.output = io.output
    const p = prices[id]
    const listed = reg.catalog[id]?.price
    const mediaRef = io && mediaPriceOf(id, io.output)
    if (mediaRef) e.reference_price = mediaRef
    else if (!c?.output?.some((o) => ['image', 'video', 'audio'].includes(o))) {
      if (p?.official) e.reference_price = { ...p.official, from: 'official' }
      else if (listed) e.reference_price = { ...listed, host: 'openrouter.ai', id, from: 'openrouter' }
      else if (p?.cheapest) e.reference_price = { ...p.cheapest, from: 'cheapest' }
    }
    const own = p?.official && limitsOf(p.official.host, p.official.id)
    const media = io?.output.some((o) => ['image', 'video', 'audio'].includes(o))
    const voted = media ? undefined : voteLimits([...(hostLimits.get(id)?.values() ?? [])])
    const context = own?.context ?? c?.context ?? voted?.context
    const maxOutput = own?.max_output ?? c?.max_output ?? voted?.max_output
    if (context) e.context = context
    if (maxOutput) e.max_output = maxOutput
    // Every catalog id that is this model.
    const legacy = new Set(d?.surplusLegacy ?? [])
    const other = (aliasMap.get(id) ?? []).filter((a) => a !== short && !legacy.has(a))
    if (other.length) e.aliases = other
    if (legacy.size) {
      e.surplus_legacy = [...legacy].sort(byKey)
      for (const l of legacy) surplusLegacy[l] = id
    }
    models[id] = e
  }
  // A row's limits, as its host states them.
  for (const [host, m] of Object.entries(modelHosts)) for (const [id, r] of Object.entries(m)) Object.assign(r, limitsOf(host, id))

  // hosts.json: per-host facts, and which hosts just resell another host.
  const lists = readLists()
  const hostState = readState('hosts')
  const hosts: Record<string, HostEntry> = {}
  const resold = resellers(new Map([...rows].map(([h, m]) => [h, [...m.values()].map((r) => r.model)])), reg.catalog, (h) => !!hostConfig[h]?.resells)
  for (const [host, m] of [...rows].sort(([a], [b]) => byKey(a, b))) {
    const bySource = new Map<string, number>()
    for (const r of m.values()) bySource.set(r.source, (bySource.get(r.source) ?? 0) + 1)
    const e: HostEntry = { rows: m.size, models: new Set([...m.values()].map((r) => r.model)).size, sources: [...bySource].sort((a, b) => b[1] - a[1] || byKey(a[0], b[0])).map(([s]) => s) }
    if (lists[host]) e.list = lists[host]
    const gone = hostState.unlisted?.[host]
    if (gone?.length) e.not_listed = gone
    if (resold.has(host)) e.resells = true
    hosts[host] = e
  }
  // Largest hosts first: a host can only mirror a larger host that is not itself a mirror.
  const bySize = [...rows.keys()].filter((h) => !h.includes('{')).sort((a, b) => rows.get(b)!.size - rows.get(a)!.size || byKey(a, b))
  const upstreams: string[] = []
  for (const host of bySize) {
    const m = rows.get(host)!
    let best: { of: string; shared: number } | undefined
    const declared = hostConfig[host]?.mirrors
    if (declared && rows.has(declared)) best = { of: declared, shared: [...m].filter(([id, r]) => rows.get(declared)!.get(id)?.model === r.model).length }
    else if (m.size >= 20)
      for (const up of upstreams) {
        const u = rows.get(up)!
        let shared = 0
        for (const [id, r] of m) if (u.get(id)?.model === r.model) shared++
        if (shared >= m.size * MIRROR_SHARE && shared >= u.size * MIRROR_COVERAGE && (!best || shared > best.shared)) best = { of: up, shared }
      }
    if (!best) {
      upstreams.push(host)
      continue
    }
    const u = rows.get(best.of)!
    const upstreamUnmapped = unmapped[best.of] ?? {}
    const upstreamGone = new Set(hostState.unlisted?.[best.of] ?? [])
    const gone = [...m.keys()].filter((id) => (!u.has(id) && !(id in upstreamUnmapped)) || upstreamGone.has(id))
    // A mirror with its own list says itself which ids are live (not_listed).
    const report = gone.length && hosts[best.of]!.list && !hosts[host]!.list
    hosts[host]!.mirrors = { of: best.of, coverage: Math.round((best.shared / u.size) * 100) / 100, ...(report ? { not_upstream: gone.sort(byKey) } : {}) }
  }

  return { modelHosts, unmapped, conflicts, needsReview, models, surplusLegacy, shortCollisions: reg.shortCollisions(), hosts }
}

function main() {
  const { files, problems } = loadHostFiles()
  if (problems.length) {
    console.error(problems.join('\n'))
    console.error(`build: ${problems.length} problem(s); run validate.ts for details`)
    process.exit(1)
  }
  const out = build(files)
  fs.rmSync(DIST_DIR, { recursive: true, force: true })
  fs.mkdirSync(DIST_DIR, { recursive: true })
  const modelHosts = stableJson(out.modelHosts)
  fs.writeFileSync(path.join(DIST_DIR, 'model-hosts.json'), modelHosts)
  fs.writeFileSync(path.join(DIST_DIR, 'unmapped.json'), stableJson(out.unmapped, 1))
  fs.writeFileSync(path.join(DIST_DIR, 'conflicts.json'), stableJson(out.conflicts, 1))
  fs.writeFileSync(path.join(DIST_DIR, 'needs-review.json'), stableJson(out.needsReview, 1))
  fs.writeFileSync(path.join(DIST_DIR, 'surplus-legacy-ids.json'), stableJson(out.surplusLegacy, 1))
  fs.writeFileSync(path.join(DIST_DIR, 'hosts.json'), stableJson(out.hosts, 1))
  const modelsJson = stableJson(out.models)
  fs.writeFileSync(path.join(DIST_DIR, 'models.json'), modelsJson)
  fs.copyFileSync(path.join(ROOT, 'host-aliases.toml'), path.join(DIST_DIR, 'host-aliases.toml'))
  if (fs.existsSync(SPEEDS_FILE)) fs.copyFileSync(SPEEDS_FILE, path.join(DIST_DIR, 'speeds.json'))
  // When and from what commit this was built (the workflow builds again after
  // committing), and how each source did, when this build follows a sync run.
  let commit = ''
  try {
    commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {}
  const reports = readReports()
  const sources = Object.fromEntries(reports.map((r) => [r.source, { ok: r.ok, finished_at: r.finishedAt, failures: r.failures.length }]))
  fs.writeFileSync(path.join(DIST_DIR, 'meta.json'), stableJson({ schema_version: SCHEMA_VERSION, generated_at: new Date().toISOString(), commit, ...(reports.length ? { sources } : {}) }, 1))

  // Per-source counts (rows in each source's files, before precedence).
  const perSource: Record<string, { hosts: number; rows: number; review: number }> = {}
  for (const s of SOURCES) perSource[s] = { hosts: 0, rows: 0, review: 0 }
  for (const bySource of files.values())
    for (const [s, f] of bySource) {
      if (f.rows.size) perSource[s]!.hosts++
      perSource[s]!.rows += f.rows.size
      perSource[s]!.review += [...f.review.keys()].filter((k) => !f.rows.has(k)).length
    }
  const hosts = Object.keys(out.modelHosts).length
  const rows = Object.values(out.modelHosts).reduce((n, m) => n + Object.keys(m).length, 0)
  const unmappedCount = Object.values(out.unmapped).reduce((n, m) => n + Object.keys(m).length, 0)
  const gz = gzipSync(modelHosts, { level: 9 }).length
  const modelIds = Object.keys(out.models).length
  const stats = { hosts, rows, modelIds, modelsGzipBytes: gzipSync(modelsJson, { level: 9 }).length, surplusLegacyIds: Object.keys(out.surplusLegacy).length, shortCollisions: out.shortCollisions.length, conflicts: out.conflicts.length, needsReview: out.needsReview.length, unmapped: unmappedCount, bytes: modelHosts.length, gzipBytes: gz }

  fs.writeFileSync(path.join(DIST_DIR, 'stats.json'), stableJson({ ...stats, perSource }, 1))
  // The browsable site: one static page that reads the JSON above.
  fs.copyFileSync(path.join(ROOT, 'site', 'index.html'), path.join(DIST_DIR, 'index.html'))
  console.log('build:', JSON.stringify(stats))
  if (out.shortCollisions.length) console.warn(`  short names shared by several models (no "short" published): ${out.shortCollisions.join(', ')}`)
  for (const [s, c] of Object.entries(perSource)) console.log(`  ${s.padEnd(10)} ${String(c.hosts).padStart(4)} hosts ${String(c.rows).padStart(6)} rows ${String(c.review).padStart(5)} needs review`)
}

if (isMain(import.meta.url)) main()
