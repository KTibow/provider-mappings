/**
 * Hosts sync/hosts.ts finds every hour by probing <base>/models for each base URL
 * models.dev and OpenRouter report (lib/discover.ts). This file is only for
 * what that can't work out by itself:
 *   - `models`: the list URL, when it isn't <base>/models for a reported base URL
 *     (or the host isn't in models.dev or OpenRouter at all);
 *   - `next`, `hints`, `include`, `pin`, `quant`, `list`, `modalities`, `group`: quirks
 *     of a host's list (see lib/hostsync.ts);
 *   - `resells`: a router lib/resellers.ts can't spot by itself.
 */
import { defaults, nextCursor, nextPage, ShapeError, type HostConfig, type Listed } from '../lib/hostsync.ts'
import { getText } from '../lib/http.ts'
import { veniceCharges, vercelCharges, type Charge } from '../lib/charges.ts'
import { probeHour } from '../lib/discover.ts'
import { categoryModalities, listedModalities, specModalities } from '../lib/modalities.ts'
import { OPERATIONS, operationOf } from '../lib/models.ts'

/**
 * Venice's list format (also uncensored.com's): an entry's operation from its
 * display name ("Grok Imagine Reference-to-Video", "Seedance 2.0 I2V"), else
 * from constraints.model_type ("image-to-video", "image-edit").
 */
function specOperation(m: Listed): string | undefined {
  const spec = m.model_spec as { name?: unknown; constraints?: { model_type?: unknown } } | undefined
  const byName = typeof spec?.name === 'string' ? operationOf(spec.name.trim().replace(/\s+/g, '-')) : undefined
  const type = spec?.constraints?.model_type === 'image-edit' ? 'edit' : spec?.constraints?.model_type
  return byName ?? (typeof type === 'string' && (OPERATIONS as readonly string[]).includes(type) ? type : undefined)
}

/**
 * Venice's video prices, which its list leaves out: a quote (POST /video/quote,
 * keyless) for each resolution the model offers, with audio and without when
 * audio is optional, at the duration it offers nearest 5 s. Each id is quoted
 * when new and then once a day; a failed quote keeps the last one. An id that
 * can't be quoted from these params alone (it needs an input video) or is
 * private gets none.
 */
async function veniceVideoQuote(m: Listed, prev: Charge[] | undefined): Promise<Charge[] | undefined> {
  if (m.type !== 'video') return undefined
  const id = String(m.id)
  if (prev && probeHour(id) !== new Date().getUTCHours() && process.env.VENICE_QUOTES !== 'all') return prev
  const c = ((m.model_spec as { constraints?: Record<string, unknown> } | undefined)?.constraints ?? {}) as { resolutions?: unknown; durations?: unknown; audio_configurable?: unknown }
  const resolutions = Array.isArray(c.resolutions) && c.resolutions.length ? c.resolutions.map(String) : [undefined]
  const durations = (Array.isArray(c.durations) ? c.durations.map(String) : []).filter((d) => /^\d+s$/.test(d))
  const duration = durations.sort((a, b) => Math.abs(parseInt(a) - 5) - Math.abs(parseInt(b) - 5) || parseInt(a) - parseInt(b))[0]
  const audios = c.audio_configurable === true ? [true, false] : [undefined]
  const out: Charge[] = []
  for (const resolution of resolutions)
    for (const audio of audios) {
      const body = { model: id, ...(resolution ? { resolution } : {}), ...(duration ? { duration } : {}), ...(audio === undefined ? {} : { audio }) }
      let res: Response
      try {
        res = await fetch('https://api.venice.ai/api/v1/video/quote', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) })
      } catch {
        return prev
      }
      if (res.status === 400 || res.status === 403 || res.status === 404) return undefined
      const q = res.ok ? ((await res.json().catch(() => ({}))) as { quote?: unknown }).quote : undefined
      if (typeof q !== 'number' || !Number.isFinite(q) || q < 0) return prev
      const when = { ...(resolution ? { resolution } : {}), ...(duration ? { duration: parseInt(duration) } : {}), ...(audio === undefined ? {} : { audio }) }
      out.push({ unit: 'request', usd: q, ...(Object.keys(when).length ? { when } : {}) })
    }
  return out.length ? out : undefined
}

/**
 * InferHub's aliases, route id -> alias id, from the data its pricing page
 * embeds: `"aliases":[{ alias, members: [{ upstreamPrefix, upstreamModelId }] }]`
 * inside Next.js's `self.__next_f.push([1,"..."])` chunks.
 */
export function inferhubAliases(html: string): Map<string, string> {
  const flight = [...html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)].map((m) => JSON.parse(m[1]!) as string).join('')
  const key = '"aliases":['
  const at = flight.indexOf(key)
  if (at < 0) throw new ShapeError('inferhub.dev/pricing has no "aliases" array; its page changed')
  let depth = 0, inString = false, escaped = false, end = -1
  for (let i = at + key.length - 1; i < flight.length && end < 0; i++) {
    const c = flight[i]
    if (escaped) escaped = false
    else if (inString) {
      if (c === '\\') escaped = true
      else if (c === '"') inString = false
    } else if (c === '"') inString = true
    else if (c === '[') depth++
    else if (c === ']' && --depth === 0) end = i
  }
  type Alias = { alias?: unknown; members?: { upstreamPrefix?: unknown; upstreamModelId?: unknown }[] }
  let aliases: Alias[]
  try {
    aliases = JSON.parse(flight.slice(at + key.length - 1, end + 1)) as Alias[]
  } catch (e) {
    throw new ShapeError(`inferhub.dev/pricing's "aliases" array doesn't parse: ${(e as Error).message}`)
  }
  const out = new Map<string, string>()
  for (const a of aliases)
    for (const m of a.members ?? []) if (typeof a.alias === 'string' && typeof m.upstreamPrefix === 'string' && typeof m.upstreamModelId === 'string') out.set(`${m.upstreamPrefix}/${m.upstreamModelId}`, a.alias)
  if (!out.size) throw new ShapeError('inferhub.dev/pricing lists no alias members; its page changed')
  return out
}

const config: Record<string, HostConfig> = {
  // OpenRouter's own ids are the model ids; ":free" ids are their free tiers
  // (variants). ":batch" is a service tier, not a model, so it is left out.
  'openrouter.ai': {
    models: 'https://openrouter.ai/api/v1/models?output_modalities=all',
    include: (m) => !String(m.id).includes(':') || String(m.id).endsWith(':free'),
  },

  // Ids like "z-ai-glm-5-3"; model_spec.modelSource is a Hugging Face URL for
  // open-weight models. "e2ee-*" ids are separate end-to-end-encrypted offerings
  // of the same weights, so they do not inherit the checkpoint hint. The default
  // list is text models only; type=all adds image, video, audio and embeddings.
  // Routes every request to a provider it picks; lists only open-weight models.
  'router.huggingface.co': { resells: true },
  'api.venice.ai': {
    models: 'https://api.venice.ai/api/v1/models?type=all',
    hints: (m) => {
      const src = (m.model_spec as { modelSource?: unknown } | undefined)?.modelSource
      if (String(m.id).startsWith('e2ee-') || typeof src !== 'string') return []
      return [src.replace(/^https?:\/\/huggingface\.co\//, '')]
    },
    // "qwen-3-6-plus" is "Qwen 3.6 Plus Uncensored".
    name: (m) => (m.model_spec as { name?: unknown } | undefined)?.name as string | undefined,
    operation: specOperation,
    modalities: specModalities,
    charges: veniceCharges,
    quote: veniceVideoQuote,
  },

  // "hf:<repo>" ids are fixed checkpoints; "syn:*" / "infinite:*" are aliases
  // Synthetic repoints over time. Entries carry the HF id and OpenRouter slug.
  'api.synthetic.new': {
    hints: (m) => [m.hugging_face_id as string, (m.openrouter as { slug?: string } | undefined)?.slug],
    pin: (m) => (String(m.id).startsWith('hf:') ? 'pinned' : 'floating'),
  },

  // Ids like "moonshotai/Kimi-K3-TEE"; `root` is the Hugging Face checkpoint.
  'llm.chutes.ai': { hints: (m) => [m.root as string] },

  // Resell Venice under Venice's ids ("e2ee-*" exist nowhere else). agent-zero's
  // /v1/models is Venice's list; mordiem's API list needs a key, but its site's
  // list is public and gives each entry's Venice id.
  'llm.agent-zero.ai': { mirrors: 'api.venice.ai' },
  'api.mordiem.com': {
    models: 'https://mordiem.com/api/models',
    list: (r) => defaults.list(r).map((m) => ({ ...m, id: m.veniceModelId })),
    mirrors: 'api.venice.ai',
  },

  // No keyless list (served.txt only). Ids like
  // "accounts/fireworks/models/llama-v3p3-70b-instruct": "3p3" is "3.3".
  'api.fireworks.ai': {
    hints: (m) => [String(m.id).replace(/^accounts\/[^/]+\/models\//, '').replace(/(\d)p(\d)/g, '$1.$2').replace(/^llama-v(\d)/, 'llama-$1')],
  },

  // Bedrock's OpenAI-compatible endpoint takes bedrock-runtime's model ids
  // (AWS's model cards list the same id for both).
  'bedrock-mantle.{region}.api.aws': { mirrors: 'bedrock-runtime.{region}.amazonaws.com' },

  // Poe answers every bot through chat completions, and its list says text out
  // for 7 of the 30 media models OpenRouter describes (Seedream 4.5, Seedance 2.0
  // Mini, Gemini 2.5 Pro TTS, ...): its "text" says nothing about the model.
  'api.poe.com': {
    modalities: (m) => { const c = listedModalities(m); return c?.output.join() === 'text' ? undefined : c },
  },

  // Lists that live somewhere other than <base>/models.
  // Media models carry their prices per image, second or character.
  'ai-gateway.vercel.sh': { charges: vercelCharges },
  'ai-gateway.kilo.ai': { models: 'https://ai-gateway.kilo.ai/api/v1/models' },
  // Hack Club AI proxies OpenRouter under OpenRouter's ids, so it's filtered the
  // same way. The account ignores Cerebras, which leaves no model unserved.
  'ai.hackclub.com': {
    models: 'https://ai.hackclub.com/proxy/v1/models',
    include: (m) => !String(m.id).includes(':') || String(m.id).endsWith(':free'),
  },
  'api.blazeapi.org': { models: 'https://api.blazeapi.org/paid/v1/models' },
  // Proxies Venice under Venice's ids ("llama-3.3-70b"), next to its own
  // display-name ids ("Claude Opus 4.7") and ":web" (web search) offers.
  'api.mor.org': { models: 'https://api.mor.org/api/v1/models', mirrors: 'api.venice.ai' },
  'api.orbio.so': { models: 'https://api.orbio.so/api/v1/models' },
  // Ids like "gemma4"; display_name says which one ("Gemma 4 31B").
  'api.sarvam.ai': { models: 'https://api.sarvam.ai/v2/models', hints: (m) => [m.display_name as string] },
  // type=all adds image and video models to the default text list.
  // Venice's list format; a bare video id is image-to-video ("seedance-2.0" is
  // "Seedance 2.0 I2V"; "seedance-2.0-t2v" is text-to-video).
  'api.uncensored.com': { models: 'https://api.uncensored.com/api/v1/models?type=all', operation: specOperation, modalities: specModalities },
  'api.usedot.xyz': { models: 'https://api.usedot.xyz/agent/v1/models' },
  // Capminal: /v1 is deprecated in favour of /api/public (Capminal, 2026-11).
  'gw.capminal.ai': { models: 'https://gw.capminal.ai/api/public/models' },
  'api.modular.com': { models: 'https://api.modular.com/models' },
  // Morph publishes its list on its website, not under the API's /v1, with each
  // id's OpenRouter slug ("morph-kimik3" is "moonshotai/kimi-k3").
  'api.morphllm.com': { models: 'https://www.morphllm.com/api/models/json', hints: (m) => [(m.openrouter as { slug?: string } | undefined)?.slug] },
  // A router: its catalog (https://api.trymorse.ai/v1/catalog) names each id's
  // upstreams (phala, lyber, heabsy, abliteration, deepinfra, ...).
  'inference.trymorse.ai': { models: 'https://inference.trymorse.ai/v1/models' },
  'chat.ionstream.ai': { models: 'https://chat.ionstream.ai/models' },
  'zro.moonmath.ai': { models: 'https://zro.moonmath.ai/models' },
  // Every listed id is "<provider>/<model>". On the chat endpoints "auto/<bare id>"
  // lets any provider that lists the id, or an id ending in it, serve it: the id
  // to use when you don't mean one provider. The list leaves those out
  // (https://aile.sh/docs/buy/routing#any-provider-for-a-bare-model). Self-hosted
  // "local/…" models are never candidates.
  'api.aile.sh': {
    also: (m) => (m.type === 'chat' && !String(m.id).startsWith('local/') ? `auto/${String(m.id).slice(String(m.id).lastIndexOf('/') + 1)}` : undefined),
  },
  // The compat /models needs a key; the native list doesn't, and one page of
  // 2000 holds it all. Every id is "<route>/<upstream id>" (`model_id`); `model`
  // is Opper's own name ("kimi-k3"), which picks a route for you (models.dev's
  // ids). The route names service tiers ("deepinfra-batch/", "munito:flex/",
  // "fireworks:priority/"), which are not the model; regions ("alibaba:eu/") are.
  // "empiriolabs/qwen3-6-35b-a3b" is EschaLabs' fine-tune ("Qwen3.6 35B A3B
  // Escha"), though its tail is Venice's name for the base model.
  'api.opper.ai': {
    models: 'https://api.opper.ai/v3/models?limit=2000',
    list: (r) => (r as { models: Listed[] }).models,
    include: (m) =>
      !String(m.id).replace(/\/.*/, '').split(/[-:]/).some((w) => ['batch', 'flex', 'priority', 'ultrafast', 'economy'].includes(w)) &&
      m.id !== 'empiriolabs/qwen3-6-35b-a3b',
    hints: (m) => [m.model as string, m.model_id as string],
    name: (m) => m.name as string,
    also: (m) => m.model as string,
  },
  // A catalog of everything Sandbase runs: `id` is a UUID and `name` the model
  // id to send. Only chat and embedding models: most entries are scraping tools
  // ("tiktok/ads/…"), and media ids put tiers mid-path ("google/veo3.1/fast/text-to-video").
  'api.sandbase.ai': {
    models: 'https://api.sandbase.ai/api/models',
    list: (r) => defaults.list(r).map((m) => ({ ...m, id: m.name })),
    include: (m) => m.type === 'llm' || m.type === 'embedding',
  },

  // InferHub lists each upstream's route ("mm/DeepSeek-Flash") and its own alias
  // for the model ("deepseek-v4.1-flash-1017") side by side, but only its
  // pricing page says which alias a route is under.
  'api.inferhub.dev': {
    list: async (r) => {
      const aliases = inferhubAliases((await getText('https://inferhub.dev/pricing', { cacheTtlMs: 30 * 60_000, attempts: 2, timeoutMs: 30_000 })).text)
      return defaults.list(r).map((m) => ({ ...m, alias: aliases.get(String(m.id)) }))
    },
    group: (m) => m.alias as string | undefined,
    aliases: { 'alitp/wan2.7-image-pro': 'alibaba/wan-2.7-pro-image', 'wan2.7-image-pro': 'alibaba/wan-2.7-pro-image' },
  },

  // fal's queue API takes the path after fal.run/ as the model id. Its list is
  // the model gallery's (https://fal.ai/models), which the site's API serves
  // without a key: `endpoint_id` is that path, 100 entries a page, "limit=500"
  // the most one page gives, the rest behind "cursor". "kind": "training"
  // entries train a LoRA; they are not models to call.
  'fal.run': {
    models: 'https://api.fal.ai/v1/models?limit=500',
    next: nextCursor,
    list: (r) => ((r as { models?: Listed[] }).models ?? []).map((m) => ({ ...m, id: m.endpoint_id })),
    include: (m) => (m.metadata as { kind?: unknown } | undefined)?.kind !== 'training',
    modalities: (m) => categoryModalities((m.metadata as { category?: unknown } | undefined)?.category),
    aliases: {
      'bytedance/seedream/v5/lite': 'bytedance-seed/seedream-5-0-lite',
      'fal-ai/kling-video/o3/4k': 'kwaivgi/kling-o3-4k',
      'fal-ai/kling-video/o3/pro': 'kwaivgi/kling-o3-pro',
      'fal-ai/kling-video/o3/standard': 'kwaivgi/kling-o3-std',
      'fal-ai/kling-video/v2.5-turbo/pro': 'kwaivgi/kling-2.5-turbo-pro',
      'fal-ai/kling-video/v2.6/pro': 'kwaivgi/kling-2.6-pro',
      'fal-ai/kling-video/v3/pro': 'kwaivgi/kling-v3.0-pro',
      'fal-ai/nano-banana-pro': 'google/gemini-3-pro-image-preview',
      'fal-ai/recraft/v4/pro': 'recraft/recraft-v4-pro',
      // "fal-ai/wan/v2.7" alone is the video model
      'fal-ai/wan/v2.7/text-to-image': 'alibaba/wan-2.7-image',
      'fal-ai/wan/v2.7/pro': 'alibaba/wan-2.7-pro-image',
      'google/nano-banana-lite': 'google/gemini-3.1-flash-lite-image',
      // only deeper paths' versions lose their "v"
      'wan/v2.6': 'alibaba/wan-2.6',
    },
  },

  // The API's own /api/v3/models needs a key; the website publishes the same
  // list (https://wavespeed.ai/models) without one, 200 entries a page at
  // most. `model_name` is the path after /api/v3/ that the API is called with;
  // `type` says what the model does ("text-to-video", "image-to-video", ...).
  'api.wavespeed.ai': {
    models: 'https://wavespeed.ai/api/models?page=1&page_size=200',
    next: nextPage,
    list: (r) => ((r as { items?: Listed[] }).items ?? []).map((m) => ({ ...m, id: m.model_name })),
    modalities: (m) => categoryModalities(m.type),
    aliases: {
      'kwaivgi/kling-v3-turbo-std': 'kwaivgi/kling-v3.0-turbo-std',
      'kwaivgi/kling-video-o3-4k': 'kwaivgi/kling-o3-4k',
      'kwaivgi/kling-video-o3-pro': 'kwaivgi/kling-o3-pro',
      'kwaivgi/kling-video-o3-std': 'kwaivgi/kling-o3-std',
      'wavespeed-ai/hunyuan-image-3': 'tencent/hunyuan-image-3.0',
      'wavespeed-ai/qwen-image-2.0': 'qwen/qwen-image-2',
      'wavespeed-ai/qwen-image-2.0-pro': 'qwen/qwen-image-2-pro',
      'x-ai/grok-imagine-image-v2.0': 'x-ai/grok-imagine-image-2.0',
      'x-ai/grok-imagine-video-v1.5': 'x-ai/grok-imagine-video-1.5',
    },
  },
}

export default config
