import { cleanQuant, guessPin, type Pin } from './rows.ts'
import type { Modalities } from './modalities.ts'
import type { Charge } from './charges.ts'

/** One entry from a host's GET /models. */
export type Listed = Record<string, unknown> & { id?: unknown }

export interface HostDef {
  /** Host key, e.g. "api.deepinfra.com". */
  host: string
  /** Public, keyless model list, usually `<base>/models`. */
  models: string
  /**
   * Entries from the response. Default: `response.data`. It may fetch more (a
   * page that says what the list doesn't); throw ShapeError when that is no
   * longer there.
   */
  list?: (response: unknown) => Listed[] | Promise<Listed[]>
  /** Skip entries that are not callable models (e.g. routers). Default: keep all. */
  include?: (m: Listed) => boolean
  /** Extra strings to match on besides the native id (HF ids, OpenRouter slugs, ...). */
  hints?: (m: Listed) => (string | null | undefined)[]
  /**
   * The host's own spellings of models (fal's "fal-ai/kling-video/o3/pro"):
   * the id without its operation ("/text-to-video", "/edit") -> model. Tried
   * exactly, before any match. A name more than one host uses goes in
   * model-aliases.toml instead.
   */
  aliases?: Record<string, string>
  /**
   * The entry's display name, when it says more than the id: its tier and
   * fine-tune words ("Qwen 3.6 Plus Uncensored") count like the id's, so a
   * heuristic match never files it under a model without them.
   */
  name?: (m: Listed) => string | undefined
  /**
   * The operation the entry is, when the list says so and the id doesn't
   * ("seedance-2.0" is "Seedance 2.0 I2V"): an operation like "image-to-video"
   * (see operationOf in lib/models.ts), or undefined for the model's default.
   */
  operation?: (m: Listed) => string | undefined
  pin?: (m: Listed) => Pin
  /**
   * What the entry takes and returns, when the list says so in a shape
   * lib/modalities.ts listedModalities doesn't read (Venice's `type`).
   */
  modalities?: (m: Listed) => Modalities | undefined
  /** Report ids we cannot map in unmapped.json (default: true unless the list has more than BIG_LIST entries). */
  reportUnmapped?: boolean
  quant?: (m: Listed) => string | undefined
  /** What the entry costs per image, second, character or request, when the list says (lib/charges.ts). */
  charges?: (m: Listed) => Charge[] | undefined
  /**
   * What the entry costs, from a quote the host gives on request where its list
   * states no price (Venice's video quotes). `prev` is the last result; return it
   * to keep it (the quote is not due, or failed), undefined to drop it.
   */
  quote?: (m: Listed, prev: Charge[] | undefined) => Promise<Charge[] | undefined>
  /**
   * The URL of the next page of a list that is paginated, or undefined after
   * the last one. `res` is the page just fetched, at `url`; see `nextCursor`
   * and `nextPage`.
   */
  next?: (res: unknown, url: string) => string | undefined
  /**
   * The host's own id this entry is filed under, when the host groups its routes
   * to one model under a name of its own (InferHub's "deepseek-v4.1-flash-1017"
   * holds "mm/DeepSeek-Flash"). An entry nothing else maps takes that id's row.
   */
  group?: (m: Listed) => string | undefined
  /**
   * Another id the host accepts for this entry that its list leaves out (aile's
   * "auto/<bare id>": any upstream that lists the id). It gets the entry's row
   * when every entry it stands for maps to the same model.
   */
  also?: (m: Listed) => string | undefined
  /**
   * This host resells another host's catalog under the same ids: an id the
   * upstream also has maps to the upstream's row (manual, openrouter, sync or
   * modelsdev, by precedence). Other ids are matched as usual.
   */
  mirrors?: string
  /**
   * The host routes to other providers but lists no closed-weight models, so
   * lib/resellers.ts can't tell by itself (Hugging Face's router).
   */
  resells?: boolean
}

/**
 * A list that answered but no longer has what its config reads (a redesigned
 * page): the host fails, keeping its rows, and so does the run, so a person looks.
 */
export class ShapeError extends Error {}

/** sync/host-config.ts entry: an explicit list URL and/or quirks. */
export type HostConfig = Partial<Omit<HostDef, 'host'>>

/** Lists longer than this are mostly arbitrary checkpoints: their unmapped ids are not reported. */
export const BIG_LIST = 2000

const obj = (v: unknown): Record<string, unknown> => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const withParam = (url: string, name: string, value: string) => {
  const u = new URL(url)
  u.searchParams.set(name, value)
  return u.toString()
}

/**
 * `next` for a cursor-paginated list (fal's): `{ has_more, next_cursor }`, and
 * "?cursor=<next_cursor>" is the next page.
 */
export function nextCursor(res: unknown, url: string): string | undefined {
  const r = obj(res)
  if (r.has_more !== true || typeof r.next_cursor !== 'string' || !r.next_cursor) return undefined
  return withParam(url, 'cursor', r.next_cursor)
}

/**
 * `next` for a list paged by number (WaveSpeed's website's): `page` is 1-based,
 * `page_size` entries a page, `total` in all; "?page=<n>" is the nth page. The
 * last page is the one that covers "total", or an empty one (were the site to
 * page by fewer entries than it reports).
 */
export function nextPage(res: unknown, url: string): string | undefined {
  const r = obj(res)
  const page = Number(r.page)
  const size = Number(r.page_size)
  const total = Number(r.total)
  if (!(page >= 1 && size >= 1) || (Array.isArray(r.items) && !r.items.length)) return undefined
  if (Number.isFinite(total) && page * size >= total) return undefined
  return withParam(url, 'page', String(page + 1))
}

export const defaults = {
  list(response: unknown): Listed[] {
    const data = (response as { data?: unknown })?.data
    if (!Array.isArray(data)) throw new Error(`expected { data: [...] }, got ${JSON.stringify(response).slice(0, 200)}`)
    return data as Listed[]
  },
  pin: (m: Listed): Pin => guessPin(String(m.id)),
  quant: (m: Listed) => cleanQuant(m.quantization),
}
