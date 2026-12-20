import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openrouterCatalogCharges, type Charge } from '../lib/charges.ts'
import { rowProblems } from '../lib/rows.ts'
import { gptImageTokens, mediaReference, quote } from '../lib/reference.ts'

test('quote picks the most specific charge and applies minimums', () => {
  const cs: Charge[] = [
    { unit: 'output_image' as const, usd: 0.04 },
    { unit: 'output_image' as const, usd: 0.08, when: { resolution: '2K' } },
    { unit: 'output_image' as const, usd: 0.12, when: { resolution: '2K', quality: 'high' } },
  ]
  assert.equal(quote(cs, { resolution: '1K' }, { output_image: 1 }), 0.04)
  assert.equal(quote(cs, { resolution: '2k' }, { output_image: 1 }), 0.08)
  assert.equal(quote(cs, { resolution: '2K', quality: 'high' }, { output_image: 2 }), 0.24)
  assert.equal(quote(cs, { size: '2048x2048' }, { output_image: 1 }), 0.08)
  // A request floor raises the whole request; a unit floor raises that unit.
  const floor = [{ unit: 'output_second' as const, usd: 0.01 }, { unit: 'request' as const, usd: 0.1, minimum: true as const }]
  assert.equal(quote(floor, {}, { output_second: 5, request: 1 }), 0.1)
  assert.equal(quote(floor, {}, { output_second: 20, request: 1 }), 0.2)
  const unitFloor = [{ unit: 'input_character' as const, usd: 10 }, { unit: 'input_character' as const, usd: 0.005, minimum: true as const }]
  assert.equal(quote(unitFloor, {}, { input_character: 100 }), 0.005)
  // A needed unit with no matching charge fails the quote.
  assert.equal(quote([{ unit: 'output_second', usd: 0.1, when: { resolution: '1080p' } }], { resolution: '720p' }, { output_second: 5 }), undefined)
  assert.equal(quote([{ unit: 'output_second', usd: 0.1, when: { duration_over: 5 } }, { unit: 'output_second', usd: 0.05 }], { duration: 8 }, { output_second: 8 }), 0.8)
})

test('gptImageTokens matches the published gpt-image-2 prices at $30/M', () => {
  // OpenAI's table for 1024x1024: low $0.006, medium $0.053, high $0.211.
  const usd = (q: 'low' | 'medium' | 'high') => Math.round(gptImageTokens('gpt-image-2', 1024, 1024, q) * 30e-6 * 1000) / 1000
  assert.deepEqual([usd('low'), usd('medium'), usd('high')], [0.006, 0.053, 0.211])
})

test('video reference prices per-job quotes at the length nearest 5 s', () => {
  const cs: Charge[] = [
    { unit: 'request' as const, usd: 0.5, when: { resolution: '720p', duration: 4 } },
    { unit: 'request' as const, usd: 0.6, when: { resolution: '720p', duration: 6 } },
    { unit: 'request' as const, usd: 0.8, when: { resolution: '720p', duration: 6, audio: true } },
    { unit: 'request' as const, usd: 1.2, when: { resolution: '1080p', duration: 6 } },
  ]
  const r = mediaReference('x/vid', ['video'], cs)
  assert.equal(r?.per, 'second')
  assert.equal(r?.at?.duration, 4)
  assert.equal(r?.usd, 0.125)
  const per = mediaReference('x/vid', ['video'], [{ unit: 'output_second', usd: 0.1, when: { resolution: '720p' } }, { unit: 'output_second', usd: 0.15, when: { resolution: '720p', audio: true } }])
  assert.deepEqual([per?.usd, per?.per, per?.at?.duration], [0.15, 'second', 5])
})

test('openrouterCatalogCharges', () => {
  const m = (pricing: Record<string, unknown>, output_modalities: string[]) => openrouterCatalogCharges({ pricing, architecture: { output_modalities } })
  assert.deepEqual(m({ request: '0.04' }, ['audio']), [{ unit: 'request', usd: 0.04 }])
  assert.deepEqual(m({ prompt: '0.000015' }, ['speech']), [{ unit: 'input_character', usd: 15 }])
  assert.equal(m({ prompt: '0.000001', completion: '0.000002' }, ['text', 'audio']), undefined)
  assert.equal(m({ prompt: '0.000001' }, ['text']), undefined)
})

test('a row names its operation in a field, not in the model id', () => {
  assert.deepEqual(rowProblems('vid-i2v', { model: 'x/vid', pin: 'pinned', operation: 'image-to-video' }), [])
  assert.equal(rowProblems('vid-i2v', { model: 'x/vid', pin: 'pinned', operation: 'dance' }).length, 1)
  assert.equal(rowProblems('vid-i2v', { model: 'x/vid:image-to-video', pin: 'pinned' }).length, 1)
})
