import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chargeProblems, openrouterImageCharges, openrouterVideoCharges, veniceCharges, vercelCharges, wavespeedCharges } from '../lib/charges.ts'

test('chargeProblems', () => {
  assert.deepEqual(chargeProblems({ unit: 'output_image', usd: 0.04, when: { resolution: '2K' }, included: 1 }), [])
  assert.deepEqual(chargeProblems({ unit: 'request', usd: 0.02, minimum: true }), [])
  assert.equal(chargeProblems({ unit: 'image', usd: 1 }).length, 1)
  assert.equal(chargeProblems({ unit: 'request', usd: -1 }).length, 1)
  assert.equal(chargeProblems({ unit: 'request', usd: 1, when: { color: 'red' } }).length, 1)
  assert.equal(chargeProblems({ unit: 'request', usd: 1, when: { audio: 'yes' } }).length, 1)
  assert.equal(chargeProblems({ unit: 'request', usd: 1, when: {} }).length, 1)
  assert.equal(chargeProblems({ unit: 'request', usd: 1, extra: 1 }).length, 1)
  assert.equal(chargeProblems({ unit: 'request', usd: 1, minimum: true, maximum: true }).length, 1)
})

test('veniceCharges', () => {
  const p = (pricing: object, type = 'image') => veniceCharges({ id: 'x', type, model_spec: { pricing } })
  assert.deepEqual(p({ generation: { usd: 0.01, diem: 0.01 }, upscale: { '2x': { usd: 0.02 } } }), [{ unit: 'output_image', usd: 0.01 }])
  assert.deepEqual(p({ generation: { usd: 0.01 }, upscale: { '2x': { usd: 0.02 } } }, 'upscale'), [{ unit: 'output_image', usd: 0.01 }, { unit: 'output_image', usd: 0.02, when: { scale: '2x' } }])
  assert.deepEqual(p({ resolutions: { '1K': { usd: 0.03 } }, quality: { '1K': { low: { usd: 0.02 } } } }), [
    { unit: 'output_image', usd: 0.02, when: { resolution: '1K', quality: 'low' } },
    { unit: 'output_image', usd: 0.03, when: { resolution: '1K' } },
  ])
  assert.deepEqual(p({ inpaint: { usd: 0.04 }, inputImages: { included: 1, additional: { usd: 0.01 } } }, 'inpaint'), [{ unit: 'output_image', usd: 0.04 }, { unit: 'input_image', usd: 0.01, included: 1 }])
  assert.deepEqual(p({ input: { usd: 3.5 } }, 'tts'), [{ unit: 'input_character', usd: 3.5 }])
  assert.deepEqual(p({ per_audio_second: { usd: 0.0001 } }, 'asr'), [{ unit: 'input_second', usd: 0.0001 }])
  assert.deepEqual(p({ per_thousand_characters: { usd: 0.03 } }, 'music'), [{ unit: 'input_character', usd: 30 }])
  assert.deepEqual(p({ durations: { 60: { usd: 0.03, min_seconds: 60, max_seconds: 60 } } }, 'music'), [{ unit: 'request', usd: 0.03, when: { duration: 60 } }])
  assert.deepEqual(p({ per_video_second: { usd: 0.18 }, per_video_second_max: { usd: 0.51 } }, 'image-to-video'), [{ unit: 'output_second', usd: 0.18, minimum: true }, { unit: 'output_second', usd: 0.51, maximum: true }])
  assert.deepEqual(p({ per_video_second: { usd: 0.1 } }, 'video'), [{ unit: 'output_second', usd: 0.1 }])
  assert.deepEqual(p({ per_audio_minute: { usd: 0.18 } }, 'text-to-audio'), [{ unit: 'output_second', usd: 0.003 }])
  assert.deepEqual(p({ generation: { usd: 1 }, tiers: { high: { usd: 1.5 } } }, '3d'), [{ unit: 'request', usd: 1 }, { unit: 'request', usd: 1.5, when: { mode: 'high' } }])
  assert.equal(p({ input: { usd: 1 } }, 'text'), undefined)
  assert.equal(p({ input: { usd: 1 } }, 'embedding'), undefined)
  assert.equal(veniceCharges({ id: 'v', type: 'video', model_spec: { pricing: null } }), undefined)
})

test('vercelCharges', () => {
  assert.deepEqual(vercelCharges({ id: 'a', type: 'image', pricing: { image: '0.04', image_dimension_quality_pricing: [{ size: '1024x1024', quality: 'high', cost: '0.17' }, { max_pixels: 1048576, cost: '0.03' }] } }), [
    { unit: 'output_image', usd: 0.04 },
    { unit: 'output_image', usd: 0.03, when: { max_pixels: 1048576 } },
    { unit: 'output_image', usd: 0.17, when: { size: '1024x1024', quality: 'high' } },
  ])
  assert.deepEqual(vercelCharges({ id: 'b', type: 'video', pricing: { video_duration_pricing: [{ resolution: '720p', cost_per_second: '0.1', audio: true }, { cost_per_second: '0.2', duration_over_seconds: 10 }] } }), [
    { unit: 'output_second', usd: 0.2, when: { duration_over: 10 } },
    { unit: 'output_second', usd: 0.1, when: { resolution: '720p', audio: true } },
  ])
  assert.deepEqual(vercelCharges({ id: 'c', type: 'video', pricing: { video_token_pricing: { tiers: [{ resolution: '1080p', no_video_input: { cost_per_million_tokens: '2.5' }, with_video_input: { cost_per_million_tokens: '1.5' } }] } } }), [
    { unit: 'output_video_token', usd: 2.5, when: { resolution: '1080p', video_input: false } },
    { unit: 'output_video_token', usd: 1.5, when: { resolution: '1080p', video_input: true } },
  ])
  assert.deepEqual(vercelCharges({ id: 'g', type: 'image', pricing: { input: '0.000005', output: '0.00003' } }), [{ unit: 'input_token', usd: 5 }, { unit: 'output_image_token', usd: 30 }])
  assert.deepEqual(vercelCharges({ id: 'd', type: 'speech', pricing: { speech_input_character_cost: '0.000015' } }), [{ unit: 'input_character', usd: 15 }])
  assert.equal(vercelCharges({ id: 'e', type: 'language', pricing: { input: '0.000001' } }), undefined)
  assert.equal(vercelCharges({ id: 'f', type: 'image', pricing: {} }), undefined)
})

test('wavespeedCharges', () => {
  assert.deepEqual(wavespeedCharges({ id: 'a', min_price: 28000, base_price: 28000, discount_rate: 95, price_unit: 'run' }), [{ unit: 'request', usd: 0.0266, minimum: true }])
  assert.deepEqual(wavespeedCharges({ id: 'b', min_price: 50000, discount_rate: 90, price_unit: 'second' }), [{ unit: 'output_second', usd: 0.045, minimum: true }])
  assert.deepEqual(wavespeedCharges({ id: 'd', min_price: 1000, price_unit: 'second', type: 'speech-to-text' }), [{ unit: 'input_second', usd: 0.001, minimum: true }])
  assert.equal(wavespeedCharges({ id: 'c', min_price: 1, price_unit: 'token' }), undefined)
})

test('openrouterVideoCharges', () => {
  assert.deepEqual(openrouterVideoCharges({ duration_seconds_with_audio_720p: '0.2', duration_seconds_without_audio_720p: '0.1' }), [
    { unit: 'output_second', usd: 0.2, when: { audio: true, resolution: '720p' } },
    { unit: 'output_second', usd: 0.1, when: { audio: false, resolution: '720p' } },
  ].sort((a, b) => JSON.stringify(a.when).localeCompare(JSON.stringify(b.when))))
  assert.deepEqual(openrouterVideoCharges({ video_tokens: '0.0000117', video_tokens_4k_with_video_input: '0.0000032' }), [
    { unit: 'output_video_token', usd: 11.7 },
    { unit: 'output_video_token', usd: 3.2, when: { resolution: '4K', video_input: true } },
  ])
  assert.deepEqual(openrouterVideoCharges({ cents_per_second_output_high_1080p: '23', minimum_cents_per_generation: '5' }), [
    { unit: 'output_second', usd: 0.23, when: { quality: 'high', resolution: '1080p' } },
    { unit: 'request', usd: 0.05, minimum: true },
  ])
  // A name it can't read leaves the model unpriced rather than half priced.
  assert.equal(openrouterVideoCharges({ duration_seconds_720p: '0.1', mystery_units: '1' }), undefined)
  assert.equal(openrouterVideoCharges({ cents_per_megapixel_second_precise: '3.5' }), undefined)
})

test('openrouterImageCharges', () => {
  assert.deepEqual(openrouterImageCharges([{ billable: 'input_image', unit: 'megapixel', cost_usd: 0.06 }, { billable: 'output_image', unit: 'megapixel', cost_usd: 0.06 }]), [
    { unit: 'output_megapixel', usd: 0.06 },
    { unit: 'input_megapixel', usd: 0.06 },
  ])
  assert.deepEqual(openrouterImageCharges([{ billable: 'output_image', unit: 'image', cost_usd: 0.04, variant: 'low_1k' }, { billable: 'output_image', unit: 'image', cost_usd: 0.035, variant: 'high_resolution' }, { billable: 'output_image', unit: 'token', cost_usd: 0.00012 }]), [
    { unit: 'output_image', usd: 0.035, when: { mode: 'high_resolution' } },
    { unit: 'output_image', usd: 0.04, when: { quality: 'low', resolution: '1K' } },
    { unit: 'output_image_token', usd: 120 },
  ])
  assert.deepEqual(openrouterImageCharges([{ billable: 'input_text', unit: 'token', cost_usd: 0.000005 }, { billable: 'input_image', unit: 'token', cost_usd: 0.000008 }]), [
    { unit: 'input_token', usd: 5 },
    { unit: 'input_image_token', usd: 8 },
  ])
  assert.deepEqual(openrouterImageCharges([{ billable: 'input_reference', unit: 'request', cost_usd: 0.005 }, { billable: 'input_font', unit: 'image', cost_usd: 0.03 }]), [
    { unit: 'input_image', usd: 0.03, when: { mode: 'font' } },
    { unit: 'request', usd: 0.005, when: { mode: 'reference' } },
  ])
  assert.equal(openrouterImageCharges([{ billable: 'output_vibes', unit: 'image', cost_usd: 1 }]), undefined)
})
