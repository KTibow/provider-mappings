import assert from 'node:assert/strict'
import { test } from 'node:test'
import { categoryModalities, decode, disjointOutput, encode, listedModalities, modalities, operationModalities, publishedOutput, specModalities, vote } from '../lib/modalities.ts'
import { Registry } from '../lib/models.ts'

test('claims are read in OpenRouter words', () => {
  assert.deepEqual(modalities(['Text', 'image/png', { type: 'image' }, 'pdf'], ['embedding']), { input: ['file', 'image', 'text'], output: ['embeddings'] })
  assert.equal(modalities(['text'], ['scores']), undefined) // nothing we know comes out
  assert.equal(modalities('text', ['text']), undefined)
  assert.deepEqual(listedModalities({ id: 'a', architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] } }), { input: ['image', 'text'], output: ['text'] })
  assert.deepEqual(listedModalities({ id: 'a', modalities: { input: ['text', 'image'], output: ['image'] } }), { input: ['image', 'text'], output: ['image'] })
  assert.equal(listedModalities({ id: 'a' }), undefined)
  // Media types: OpenRouter's text-to-speech and speech-to-text words are what comes back.
  assert.deepEqual(modalities(['text'], ['speech']), { input: ['text'], output: ['audio'] })
  assert.deepEqual(modalities(['audio'], ['transcription']), { input: ['audio'], output: ['text'] })
  assert.deepEqual(modalities(['text'], ['reranking']), { input: ['text'], output: ['rerank'] })
  assert.deepEqual(decode(encode({ input: ['image', 'text'], output: ['video'] })), { input: ['image', 'text'], output: ['video'] })
})

test("Venice's list format", () => {
  assert.deepEqual(specModalities({ id: 'k', type: 'text', model_spec: { capabilities: { supportsVision: true, supportsVideoInput: false } } }), { input: ['image', 'text'], output: ['text'] })
  assert.deepEqual(specModalities({ id: 'v', type: 'video', model_spec: { constraints: { model_type: 'image-to-video', audio_input: true } } }), { input: ['audio', 'image', 'text'], output: ['video'] })
  assert.deepEqual(specModalities({ id: 'v', type: 'video', model_spec: { constraints: { model_type: 'text-to-video' } } }), { input: ['text'], output: ['video'] })
  assert.deepEqual(specModalities({ id: 'm', type: 'music', model_spec: { prompt_character_limit: 0, accepted_audio_formats: ['mp3'] } }), { input: ['audio'], output: ['audio'] })
  assert.deepEqual(specModalities({ id: 't', type: 'tts', model_spec: {} }), { input: ['text'], output: ['audio'] })
  assert.equal(specModalities({ id: 'x', type: 'decision', model_spec: {} }), undefined)
})

test('the vote: most hosts win; a tie keeps only what both say', () => {
  const c = (i: string, o = 'text') => ({ input: i.split(','), output: o.split(',') })
  assert.deepEqual(vote([c('image,text'), c('image,text'), c('text')]), c('image,text'))
  assert.deepEqual(vote([c('image,text,video'), c('image,text')]), c('image,text'))
  assert.equal(vote([c('text', 'image'), c('text', 'video')]), undefined)
  assert.equal(vote([]), undefined)
})

test("an operation's own modalities", () => {
  assert.deepEqual(operationModalities('image-to-video', ['video']), { input: ['image', 'text'], output: ['video'] })
  assert.deepEqual(operationModalities('edit', ['image']), { input: ['image', 'text'], output: ['image'] })
  assert.deepEqual(operationModalities('edit', ['video']), { input: ['text', 'video'], output: ['video'] })
  assert.equal(operationModalities('edit', undefined), undefined)
})

test("fal's and WaveSpeed's category", () => {
  assert.deepEqual(categoryModalities('image-to-video'), { input: ['image', 'text'], output: ['video'] })
  assert.deepEqual(categoryModalities('text-to-video'), { input: ['text'], output: ['video'] })
  assert.deepEqual(categoryModalities('reference-to-video'), { input: ['image', 'text'], output: ['video'] })
  assert.deepEqual(categoryModalities('text-to-speech'), { input: ['text'], output: ['audio'] })
  assert.deepEqual(categoryModalities('speech-to-text'), { input: ['audio', 'text'], output: ['text'] })
  assert.deepEqual(categoryModalities('video-to-text'), { input: ['text', 'video'], output: ['text'] })
  assert.deepEqual(categoryModalities('llm'), { input: ['text'], output: ['text'] })
  assert.deepEqual(categoryModalities('vision'), { input: ['image', 'text'], output: ['text'] })
  assert.equal(categoryModalities('image-to-3d'), undefined)
  assert.equal(categoryModalities('training'), undefined)
  assert.equal(categoryModalities(undefined), undefined)
})

test("what the list says an entry returns, against what the model returns", () => {
  assert.equal(disjointOutput({ input: ['text'], output: ['video'] }, ['text']), true)
  assert.equal(disjointOutput({ input: ['text'], output: ['text'] }, ['embeddings']), false) // "text" is what an OpenAI-compatible list calls everything
  assert.equal(disjointOutput({ input: ['text'], output: ['audio'] }, ['speech']), false)
  assert.equal(disjointOutput({ input: ['text'], output: ['image'] }, ['image', 'text']), false)
  assert.equal(disjointOutput(undefined, ['text']), false)
  assert.equal(disjointOutput({ input: ['text'], output: ['video'] }, undefined), false)
})

test('what a model returns: OpenRouter, else what hosts say', () => {
  const reg = new Registry({ 'openai/gpt-image-2': { input: ['text'], output: ['image'] }, 'google/gemini-2.5-flash-tts': { input: ['text'], output: ['speech'] } }, new Map([['venice/mmaudio-v2', { aliases: [], surplusLegacy: [] }], ['venice/mmaudio-v2:edit', { aliases: [], surplusLegacy: [] }]]))
  assert.deepEqual(publishedOutput(reg, {}, 'openai/gpt-image-2'), ['image'])
  assert.deepEqual(publishedOutput(reg, {}, 'google/gemini-2.5-flash-tts'), ['audio'])
  assert.equal(publishedOutput(reg, {}, 'venice/mmaudio-v2'), undefined)
  assert.deepEqual(publishedOutput(reg, { 'venice/mmaudio-v2': { 'api.venice.ai': 'text>audio', fal: 'text>audio', other: 'text>video' } }, 'venice/mmaudio-v2'), ['audio'])
  // A variant is described by its model.
  assert.deepEqual(publishedOutput(reg, { 'venice/mmaudio-v2': { fal: 'text>audio' } }, 'venice/mmaudio-v2:edit'), ['audio'])
})
