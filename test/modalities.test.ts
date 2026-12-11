import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decode, encode, listedModalities, mediaModalities, modalities, operationModalities, specModalities, vote } from '../lib/modalities.ts'

test('claims are read in OpenRouter words', () => {
  assert.deepEqual(modalities(['Text', 'image/png', { type: 'image' }, 'pdf'], ['embedding']), { input: ['file', 'image', 'text'], output: ['embeddings'] })
  assert.equal(modalities(['text'], ['scores']), undefined) // nothing we know comes out
  assert.equal(modalities('text', ['text']), undefined)
  assert.deepEqual(listedModalities({ id: 'a', architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] } }), { input: ['image', 'text'], output: ['text'] })
  assert.deepEqual(listedModalities({ id: 'a', modalities: { input: ['text', 'image'], output: ['image'] } }), { input: ['image', 'text'], output: ['image'] })
  assert.equal(listedModalities({ id: 'a' }), undefined)
  // A media-type list's audio: transcription in, no claim out (speech or music?).
  assert.deepEqual(mediaModalities(['audio'], ['text']), { input: ['audio'], output: ['transcription'] })
  assert.equal(mediaModalities(['text'], ['audio']), undefined)
  assert.deepEqual(mediaModalities(['text'], ['speech']), { input: ['text'], output: ['speech'] })
  assert.deepEqual(mediaModalities(['audio', 'text'], ['audio', 'text']), { input: ['audio', 'text'], output: ['audio', 'text'] })
  assert.deepEqual(decode(encode({ input: ['image', 'text'], output: ['video'] })), { input: ['image', 'text'], output: ['video'] })
})

test("Venice's list format", () => {
  assert.deepEqual(specModalities({ id: 'k', type: 'text', model_spec: { capabilities: { supportsVision: true, supportsVideoInput: false } } }), { input: ['image', 'text'], output: ['text'] })
  assert.deepEqual(specModalities({ id: 'v', type: 'video', model_spec: { constraints: { model_type: 'image-to-video', audio_input: true } } }), { input: ['audio', 'image', 'text'], output: ['video'] })
  assert.deepEqual(specModalities({ id: 'v', type: 'video', model_spec: { constraints: { model_type: 'text-to-video' } } }), { input: ['text'], output: ['video'] })
  assert.deepEqual(specModalities({ id: 'm', type: 'music', model_spec: { prompt_character_limit: 0, accepted_audio_formats: ['mp3'] } }), { input: ['audio'], output: ['audio'] })
  assert.deepEqual(specModalities({ id: 't', type: 'tts', model_spec: {} }), { input: ['text'], output: ['speech'] })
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
