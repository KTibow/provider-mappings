/**
 * What a model takes and returns: media types (text, image, video, audio, and
 * file in), or for an API that returns no media, embeddings, rerank or decisions.
 *
 * OpenRouter's catalog is the first source (lib/models.ts toCatalog), in these
 * words: its "speech" (text-to-speech) is audio and its "transcription" text,
 * since nothing else tells speech from music (Vercel files music under
 * "speech", its endpoint). For the rest, the host sync and the models.dev sync
 * record what each host says about the id it serves (a "claim"); the build takes
 * the claim most hosts agree on (vote). A host's claim is about its own endpoint:
 * one host may not pass video through to a model that takes it, which is why
 * it is a vote and never fills in a model OpenRouter already describes.
 */
import type { Listed } from './hostsync.ts'
import type { Registry } from './models.ts'

export interface Modalities {
  input: string[]
  output: string[]
}

const INPUT = new Set(['text', 'image', 'video', 'audio', 'file'])
const OUTPUT = new Set(['text', 'image', 'video', 'audio', 'embeddings', 'rerank', 'decisions'])
const INPUT_WORD: Record<string, string> = { pdf: 'file', document: 'file', application: 'file', images: 'image' }
const OUTPUT_WORD: Record<string, string> = { speech: 'audio', transcription: 'text', embedding: 'embeddings', vector: 'embeddings', decision: 'decisions', reranking: 'rerank' }

/** One input word: "image/png" and { type: "image" } are "image"; "pdf" is "file". */
function inputWord(v: unknown): string {
  const s = String(v !== null && typeof v === 'object' ? (v as { type?: unknown }).type : v).toLowerCase().split('/')[0]!
  return INPUT_WORD[s] ?? s
}
const outputWord = (v: unknown): string => { const s = String(v).toLowerCase(); return OUTPUT_WORD[s] ?? s }

/** A claim in these words, or undefined when either side says nothing we know. */
export function modalities(input: unknown, output: unknown): Modalities | undefined {
  if (!Array.isArray(input) || !Array.isArray(output)) return undefined
  const i = [...new Set(input.map(inputWord))].filter((w) => INPUT.has(w)).sort()
  const o = [...new Set(output.map(outputWord))].filter((w) => OUTPUT.has(w)).sort()
  return i.length && o.length ? { input: i, output: o } : undefined
}

const obj = (v: unknown): Record<string, unknown> => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

/**
 * The common list shapes: OpenRouter's (`architecture.input_modalities`), the
 * same at top level, and models.dev's / Vercel's (`modalities.input`).
 */
export function listedModalities(m: Listed): Modalities | undefined {
  const a = obj(m.architecture)
  const md = obj(m.modalities)
  return modalities(m.input_modalities ?? a.input_modalities ?? md.input, m.output_modalities ?? a.output_modalities ?? md.output)
}

/**
 * Venice's list format (also uncensored.com's): `type` says what comes out; a
 * text model's capabilities and a video model's constraints say what goes in.
 */
export function specModalities(m: Listed): Modalities | undefined {
  const spec = obj(m.model_spec)
  const caps = obj(spec.capabilities)
  const cons = obj(spec.constraints)
  const kind = String(cons.model_type ?? '')
  switch (m.type) {
    case 'text':
      return modalities(['text', ...(caps.supportsVision ? ['image'] : []), ...(caps.supportsVideoInput ? ['video'] : []), ...(caps.supportsAudioInput ? ['audio'] : [])], ['text'])
    case 'image': return modalities(['text'], ['image'])
    case 'inpaint': return modalities(['image', 'text'], ['image'])
    case 'upscale': return modalities(['image'], ['image'])
    case 'video':
      return modalities(['text', ...(/image|reference/.test(kind) ? ['image'] : []), ...(cons.video_input || /edit|video-to/.test(kind) ? ['video'] : []), ...(cons.audio_input ? ['audio'] : [])], ['video'])
    // Music, sound effects and audio tools: a voice changer takes audio and no prompt.
    case 'music':
      return modalities([...(spec.prompt_character_limit === 0 ? [] : ['text']), ...(spec.accepted_audio_formats || spec.supports_reference_audios ? ['audio'] : [])], ['audio'])
    case 'tts': return modalities(['text'], ['audio'])
    case 'asr': return modalities(['audio'], ['text'])
    case 'embedding': return modalities(['text'], ['embeddings'])
    default: return undefined
  }
}

/**
 * A list that says what an entry does as "<input>-to-<output>" (fal's
 * `metadata.category`, WaveSpeed's `type`: "image-to-video", "text-to-speech"),
 * or as a kind ("llm", "vision"). A prompt goes in with whatever else does.
 * "text-to-speech" is audio out, like OpenRouter's word for it.
 */
export function categoryModalities(category: unknown): Modalities | undefined {
  const c = String(category ?? '').trim().toLowerCase()
  const m = /^([a-z]+)-to-([a-z]+)$/.exec(c)
  if (m) {
    const from = { reference: 'image', speech: 'audio' }[m[1]!] ?? m[1]!
    return modalities([from, ...(from === 'text' ? [] : ['text'])], [{ speech: 'audio' }[m[2]!] ?? m[2]!])
  }
  if (c === 'llm') return modalities(['text'], ['text'])
  if (c === 'vision') return modalities(['image', 'text'], ['text'])
  return undefined
}

/**
 * True when a list says an entry returns an image, a video or audio, and
 * OpenRouter says the model returns none of them: the id is an endpoint of
 * another kind than the model ("o3/pro" on a video host is not OpenRouter's
 * o3-pro). A list that says "text" says nothing here: OpenAI-compatible lists
 * call embeddings, rerank and speech "text" as well.
 */
export function disjointOutput(claim: Modalities | undefined, output: unknown): boolean {
  const media = claim?.output.filter((o) => o !== 'text') ?? []
  if (!media.length || !Array.isArray(output) || !output.length) return false
  const own = output.map(outputWord)
  return media.every((o) => !own.includes(o))
}

/**
 * What a model returns, as this repo publishes it: OpenRouter's word for it
 * (in the words used here), else what most hosts that serve it say (the vote
 * over every claim, "model -> host -> claim"). Undefined when neither says.
 */
export function publishedOutput(reg: Registry, claims: Claims, model: string): string[] | undefined {
  if (reg.describes(model)) return (reg.catalog[model]?.output ?? []).map(outputWord)
  return vote(Object.values(claims[model] ?? {}).map(decode))?.output
}

/** state/modalities-<source>.json: model id -> host -> claim, as "image,text>video". */
export type Claims = Record<string, Record<string, string>>
export const encode = (m: Modalities): string => `${m.input.join(',')}>${m.output.join(',')}`
/** A host's claim for a model, adding to what its other ids for the model claim (an image-to-video id takes an image). */
export const addClaim = (prev: string | undefined, m: Modalities): string => {
  const p = prev ? decode(prev) : { input: [], output: [] }
  return encode({ input: [...new Set([...p.input, ...m.input])].sort(), output: [...new Set([...p.output, ...m.output])].sort() })
}
export const decode = (s: string): Modalities => { const [i = '', o = ''] = s.split('>'); return { input: i.split(','), output: o.split(',') } }

/**
 * What most claims say, input and output each on its own. On a tie, only what
 * every tied answer has (so one host's extra "video" never wins a 1:1 tie).
 */
export function vote(claims: Modalities[]): Modalities | undefined {
  if (!claims.length) return undefined
  const side = (pick: (m: Modalities) => string[]): string[] | undefined => {
    const count = new Map<string, number>()
    for (const c of claims) { const k = pick(c).join(','); count.set(k, (count.get(k) ?? 0) + 1) }
    const best = Math.max(...count.values())
    const tied = [...count].filter(([, n]) => n === best).map(([k]) => new Set(k.split(',')))
    const common = [...tied[0]!].filter((w) => tied.every((t) => t.has(w))).sort()
    return common.length ? common : undefined
  }
  const input = side((c) => c.input)
  const output = side((c) => c.output)
  return input && output ? { input, output } : undefined
}

/**
 * A media operation's own modalities, from what its model returns: image-to-video
 * takes an image and a prompt; an edit takes what the model makes, and a prompt.
 */
export function operationModalities(operation: string, modelOutput: string[] | undefined): Modalities | undefined {
  const out = modelOutput?.includes('video') ? 'video' : modelOutput?.includes('image') ? 'image' : undefined
  if (operation === 'edit') return out ? { input: [out, 'text'].sort(), output: [out] } : undefined
  return { input: ['image', 'text'], output: ['video'] } // image-to-video, (enhanced-)reference-to-video, transition
}
