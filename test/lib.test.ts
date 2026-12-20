import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Matcher, Registry, isFree, normalizedForms, operationOf, registryMatcher, settlePin, shortName, splitVariant, tierMismatch, toCatalog, toPrice, undecorate, operationFor } from '../lib/models.ts'
import { nextCursor, nextPage, ShapeError } from '../lib/hostsync.ts'
import { inferhubAliases } from '../sync/host-config.ts'
import { categoryModalities } from '../lib/modalities.ts'
import { parseBaseUrl } from '../lib/host.ts'
import { formatRows, guessPin, readRowsText, type Row, type RowsFile } from '../lib/rows.ts'
import { catalogDates, formatServed, mainIds, merge, readServedText, undatedAlias, type HostFiles } from '../lib/store.ts'
import { mapEntries } from '../sync/hosts.ts'
import type { Source } from '../lib/paths.ts'
import { resellers } from '../lib/resellers.ts'
import { listedLimits, mergeLimits, voteLimits } from '../lib/limits.ts'

test('short names and the registry', () => {
  assert.equal(shortName('moonshotai/Kimi-K3'), 'kimi-k3')
  assert.equal(shortName('baidu/ernie-5.5-flash-preview:free'), 'ernie-5.5-flash-preview')
  const reg = new Registry(
    {
      'moonshotai/kimi-k3': { permaslug: 'moonshotai/kimi-k3-20260715' },
      'openai/gpt-oss-120b': { permaslug: 'openai/gpt-oss-120b' },
      'voyageai/rerank-3': { permaslug: 'voyageai/rerank-3-20260930', formerly: ['mongodb/rerank-3'] },
      'a/dup': {}, 'b/dup': {},
      '~typesafe/jev-latest': { floating: true },
    },
    new Map([['openai/gpt-oss-120b', { aliases: [], surplusLegacy: ['openai-gpt-oss-120b'] }]]),
  )
  assert.equal(reg.resolve('kimi-k3'), 'moonshotai/kimi-k3')
  assert.equal(reg.resolve('MoonshotAI/Kimi-K3'), 'moonshotai/kimi-k3')
  assert.equal(reg.resolve('moonshotai/kimi-k3-20260715'), 'moonshotai/kimi-k3')
  assert.equal(reg.resolve('openai-gpt-oss-120b'), 'openai/gpt-oss-120b')
  assert.equal(reg.resolve('alibaba/kimi-k3'), 'moonshotai/kimi-k3') // models.dev vendor spelling
  assert.equal(reg.resolve('mongodb/rerank-3'), 'voyageai/rerank-3')
  assert.equal(reg.resolve('dup'), undefined) // ambiguous short name
  assert.equal(reg.ofSlug('aleph-alpha/kolibri-1'), 'aleph-alpha/kolibri-1')
  assert.deepEqual(reg.aliasesOf().get('openai/gpt-oss-120b'), ['gpt-oss-120b', 'openai-gpt-oss-120b'])
  assert.equal(reg.shortOf('moonshotai/kimi-k3'), 'kimi-k3')
  assert.equal(reg.shortOf('a/dup'), undefined)
  assert.deepEqual(reg.shortCollisions(), ['dup'])
  assert.equal(reg.floatingFor('accounts/fireworks/routers/jev-latest'), '~typesafe/jev-latest')
  assert.deepEqual(settlePin(reg, 'jev-latest', 'typesafe/jev-1.14', 'floating'), { model: '~typesafe/jev-latest', pin: 'floating' })
  assert.equal(settlePin(reg, 'syn:large:text', 'moonshotai/kimi-k3', 'floating'), undefined)
  assert.equal(reg.floatingFor('jev'), '~typesafe/jev-latest') // bare moving alias -> "~…-latest"
  assert.deepEqual(settlePin(reg, 'kimi-k3', 'moonshotai/kimi-k3', 'pinned'), { model: 'moonshotai/kimi-k3', pin: 'pinned' })
})

test('host keys', () => {
  const ok = (u: string) => { const p = parseBaseUrl(u); return p.kind === 'ok' ? [p.host, p.family] : p.kind }
  assert.deepEqual(ok('https://api.together.xyz/v1'), ['api.together.xyz', false])
  assert.deepEqual(ok('https://WWW.Example.COM:8443/v1/'), ['www.example.com', false])
  assert.deepEqual(ok('https://api.cloudflare.com/client/v4/accounts/{accountId}/ai/v1'), ['api.cloudflare.com', false])
  assert.equal(ok('not_used'), 'none')
  assert.deepEqual(ok('https://${SNOWFLAKE_ACCOUNT}.snowflakecomputing.com/api'), ['{account}.snowflakecomputing.com', true])
  assert.deepEqual(ok('https://bedrock-mantle.${AWS_REGION}.api.aws/v1'), ['bedrock-mantle.{region}.api.aws', true])
  assert.equal(ok('https://${DATABRICKS_HOST}/ai-gateway/v1'), 'none')
  assert.equal(ok('http://127.0.0.1:1234/v1'), 'none')
})

test('matcher: exact, normalized, ambiguity', () => {
  const m = new Matcher()
  m.add('z-ai/glm-5.3', 'glm-5.3')
  m.add('moonshotai/Kimi-K3', 'kimi-k3')
  assert.deepEqual(m.match(['z-ai-glm-5-3']), { model: 'glm-5.3', via: 'normalized' })
  assert.deepEqual(m.match(['moonshotai/kimi-k3']), { model: 'kimi-k3', via: 'exact' })
  assert.equal(m.match(['moonshotai/Kimi-K3-TEE'])?.model, 'kimi-k3')
  m.add('other/glm-5.3', 'something-else')
  assert.equal(m.match(['glm-5-3']), undefined) // ambiguous now
  assert.equal(m.match(['auto']), undefined)
})

test('tier words block heuristic folding', () => {
  assert.equal(tierMismatch('kimi-k3-fast', 'kimi-k3'), 'fast')
  assert.equal(tierMismatch('e2ee-gpt-oss-120b-p', 'openai-gpt-oss-120b'), 'e2ee')
  assert.equal(tierMismatch('glm-5v-turbo', 'glm-5v-turbo'), undefined)
  assert.equal(tierMismatch('deepseek-v4-1-flash-economy-261017', 'deepseek/deepseek-v4.1-flash-1017'), 'economy')
  assert.equal(tierMismatch('infer/claude-opus-5-5:low-cost', 'anthropic/claude-opus-5.5'), 'cost')
})

test('abliterated, obliterated and heretic builds are the uncensored bucket', () => {
  assert.equal(undecorate('pqhaz/DeepSeek-V4.1-Flash-1017-heretic'), 'pqhaz/DeepSeek-V4.1-Flash-1017-uncensored')
  assert.equal(undecorate('OBLITERATUS/Qwen3.8-27B-OBLITERATED'), 'OBLITERATUS/Qwen3.8-27B-uncensored')
  assert.equal(tierMismatch('glm-5.3-abliterated', 'z-ai/glm-5.3-uncensored'), undefined)
  assert.equal(tierMismatch('glm-5.3-abliterated', 'z-ai/glm-5.3'), 'uncensored') // never the base model
  assert.equal(tierMismatch('glm-4.7-flash-heretic', 'olafangensan/glm-4.7-flash-heretic'), undefined)
  assert.equal(undecorate('abliteration-ai/abliterated-model'), 'abliteration-ai/uncensored-model') // only a fallback candidate: the id itself matches first
})

test('a reasoning mode OpenRouter lists as a model is that model', () => {
  const m = (id: string, description: string) => ({ id, canonical_slug: `${id}-20261117`, description, pricing: { prompt: '0.000002', completion: '0.00001', input_cache_read: '0.0000001' } }) as Parameters<typeof toCatalog>[0][number]
  const c = toCatalog([
    m('openai/gpt-6.2-sol', 'GPT-6.2 Sol is an upgrade to GPT-6.1 Sol.'),
    m('openai/gpt-6.2-sol-pro', 'GPT-6.2 Sol Pro is the same underlying model as [GPT-6.2 Sol](https://openrouter.ai/openai/gpt-6.2-sol), served with `reasoning.mode` set to `pro`.'),
    m('openai/gpt-5.5', 'GPT-5.5.'),
    m('openai/gpt-5.5-pro', 'GPT-5.5 Pro is OpenAI’s high-capability model.'), // a model of its own
    m('a/orphan-pro', 'Orphan Pro is the same underlying model as [Orphan](https://openrouter.ai/a/orphan).'), // of a model nobody lists
  ])
  assert.equal(c['openai/gpt-6.2-sol-pro']?.same_as, 'openai/gpt-6.2-sol')
  assert.equal(c['openai/gpt-5.5-pro']?.same_as, undefined)
  assert.equal(c['a/orphan-pro']?.same_as, undefined)
  assert.deepEqual(c['openai/gpt-6.2-sol']?.price, { input: 2, output: 10, cache_read: 0.1 })
  const reg = new Registry(c)
  for (const n of ['openai/gpt-6.2-sol-pro', 'gpt-6.2-sol-pro', 'openai/gpt-6.2-sol-pro-20261117']) assert.equal(reg.resolve(n), 'openai/gpt-6.2-sol')
  assert.equal(reg.resolve('gpt-5.5-pro'), 'openai/gpt-5.5-pro')
  assert.ok(!reg.ids().includes('openai/gpt-6.2-sol-pro') && reg.ids().includes('openai/gpt-5.5-pro'))
  assert.deepEqual(reg.aliasesOf().get('openai/gpt-6.2-sol'), ['gpt-6.2-sol', 'gpt-6.2-sol-pro', 'openai/gpt-6.2-sol-pro'])
  // "pro" is that model's mode, however the host spells the id; on GPT-5.5 it is another model.
  assert.equal(reg.tierMismatch('openai-gpt-62-sol-pro', 'openai/gpt-6.2-sol'), undefined)
  assert.ok(reg.tierMismatch('gpt-6.2-sol-pro-fast', 'openai/gpt-6.2-sol')) // a tier of the mode is still a tier
  assert.equal(reg.tierMismatch('gpt-5.5-pro', 'openai/gpt-5.5'), 'pro')
  const out = mapEntries({ reg, matcher: registryMatcher(reg) }, undefined, [{ id: 'openai-gpt-62-sol-pro' }, { id: 'gpt-6.2-sol-pro' }, { id: 'openai-gpt-55-pro' }])
  assert.deepEqual([...out.rows].map(([id, r]) => [id, r.model]), [['openai-gpt-62-sol-pro', 'openai/gpt-6.2-sol'], ['gpt-6.2-sol-pro', 'openai/gpt-6.2-sol'], ['openai-gpt-55-pro', 'openai/gpt-5.5-pro']])
  // The row says which mode the id is fixed to; the plain id and a real Pro model say nothing.
  assert.deepEqual([...out.rows.values()].map((r) => r.mode), ['pro', 'pro', undefined])
  const more = mapEntries({ reg, matcher: registryMatcher(reg) }, undefined, [{ id: 'gpt-6.2-sol' }, { id: 'GPT-6.2 Sol Pro' }, { id: 'openai/gpt-6.2-sol-pro:free' }])
  assert.deepEqual([...more.rows].map(([id, r]) => [id, r.model, r.mode, r.free]), [['gpt-6.2-sol', 'openai/gpt-6.2-sol', undefined, undefined], ['GPT-6.2 Sol Pro', 'openai/gpt-6.2-sol', 'pro', undefined], ['openai/gpt-6.2-sol-pro:free', 'openai/gpt-6.2-sol', 'pro', true]])
  const text = formatRows([], { rows: out.rows, review: new Map() })
  assert.match(text, /\["gpt-6.2-sol-pro"\]\nmodel = "openai\/gpt-6.2-sol"\npin = "pinned"\nmode = "pro"\n/)
  assert.equal(readRowsText(text).rows.get('gpt-6.2-sol-pro')?.mode, 'pro')
})

test('prices are USD per 1M tokens, and only token prices', () => {
  assert.deepEqual(toPrice({ input: '0.0000001453', output: '0.0000122894' }, 1e6), { input: 0.1453, output: 12.2894 })
  assert.deepEqual(toPrice({ input: 0.13, output: 0, cache_read: 0 }), { input: 0.13, output: 0 }) // embeddings
  assert.equal(toPrice({ input: 0, output: 0 }), undefined) // free, a subscription plan, or priced per image
  assert.equal(toPrice({ input: '-1', output: '-1' }, 1e6), undefined) // OpenRouter's routers
  assert.equal(toPrice(undefined), undefined)
})

test('the main id among several a host has for one model', () => {
  const reg = new Registry({ 'deepseek/deepseek-v4-pro': {}, 'z-ai/glm-5.1': {}, 'anthropic/claude-fable-5': {}, 'openai/gpt-5': {}, 'openai/gpt-5-mini': {} })
  const rows = (o: Record<string, string | [string, Partial<Row>]>) => new Map(Object.entries(o).map(([id, v]) => [id, { model: typeof v === 'string' ? v : v[0], pin: 'pinned' as const, ...(typeof v === 'string' ? {} : v[1]) }]))
  const D = 'deepseek/deepseek-v4-pro'
  // One upstream, a region: each adds to an id the host also has.
  assert.deepEqual([...mainIds(rows({ 'deepseek-v4-pro': D, 'alibaba/deepseek-v4-pro': D, 'alibaba/deepseek-v4-pro@eu': D }), reg)], [['alibaba/deepseek-v4-pro', 'deepseek-v4-pro'], ['alibaba/deepseek-v4-pro@eu', 'deepseek-v4-pro']])
  // A reasoning switch is the other way round: models reason by default, so the id with reasoning on is the main one.
  assert.deepEqual([...mainIds(rows({ 'deepseek-v4-pro': D, 'alibaba/deepseek-v4-pro': D, 'deepseek-v4-pro:thinking': D }), reg)], [['deepseek-v4-pro', 'deepseek-v4-pro:thinking'], ['alibaba/deepseek-v4-pro', 'deepseek-v4-pro:thinking']])
  assert.deepEqual([...mainIds(rows({ 'gpt-5-reasoning': 'openai/gpt-5', 'gpt-5': 'openai/gpt-5' }), reg)], [['gpt-5', 'gpt-5-reasoning']])
  // Not when the word is the model's own name: these are two spellings of one id.
  const T = new Registry({ 'moonshotai/kimi-k2-thinking': {} })
  assert.deepEqual([...mainIds(rows({ 'kimi-k2-thinking': 'moonshotai/kimi-k2-thinking', 'moonshotai/kimi-k2-thinking': 'moonshotai/kimi-k2-thinking' }), T)], [['moonshotai/kimi-k2-thinking', 'kimi-k2-thinking']])
  // The model's own vendor in front is no filter (however the host spells it), and neither is "auto/".
  assert.deepEqual([...mainIds(rows({ 'TEE/deepseek-v4-pro': D, 'deepseek/deepseek-v4-pro': D }), reg)], [['TEE/deepseek-v4-pro', 'deepseek/deepseek-v4-pro']])
  assert.deepEqual([...mainIds(rows({ 'alibaba/glm-5.1': 'z-ai/glm-5.1', 'zhipu/glm-5-1': 'z-ai/glm-5.1', 'zhipu/glm-5.1': 'z-ai/glm-5.1' }), reg)], [['alibaba/glm-5.1', 'zhipu/glm-5-1'], ['zhipu/glm-5.1', 'zhipu/glm-5-1']])
  assert.deepEqual([...mainIds(rows({ 'auto/deepseek/deepseek-v4-pro': D, 'deepinfra/deepseek/deepseek-v4-pro': D }), reg)], [['deepinfra/deepseek/deepseek-v4-pro', 'auto/deepseek/deepseek-v4-pro']])
  assert.deepEqual([...mainIds(rows({ 'anthropic/claude-fable-5': 'anthropic/claude-fable-5', 'claude-fable-5': 'anthropic/claude-fable-5' }), reg)], [['anthropic/claude-fable-5', 'claude-fable-5']]) // two spellings: the shorter
  // A snapshot beside its alias; another model's id is never a main.
  assert.deepEqual([...mainIds(rows({ 'gpt-5': 'openai/gpt-5', 'gpt-5-2025-08-07': 'openai/gpt-5', 'gpt-5-mini': 'openai/gpt-5-mini' }), reg)], [['gpt-5-2025-08-07', 'gpt-5']])
  // No id of the host's own, only one per upstream: none is a variant of another.
  assert.equal(mainIds(rows({ 'cc/claude-fable-5': 'anthropic/claude-fable-5', 'orcarouter/anthropic/claude-fable-5': 'anthropic/claude-fable-5', 'vercel-ai-gateway/anthropic/claude-fable-5': 'anthropic/claude-fable-5' }), reg).size, 0)
  // A free tier or a mode is not a variant of the plain id: the row already says what it is.
  assert.deepEqual([...mainIds(rows({ 'gpt-5': 'openai/gpt-5', 'gpt-5:free': ['openai/gpt-5', { free: true }], 'azure/gpt-5:free': ['openai/gpt-5', { free: true }] }), reg)], [['azure/gpt-5:free', 'gpt-5:free']])
})

test('an id a host accepts without listing it gets the row of the ids it stands for', () => {
  const reg = new Registry({ 'anthropic/claude-fable-5.1': {}, 'openai/gpt-5': {}, 'openai/gpt-5-mini': {} })
  const def = { also: (m: { id?: unknown; type?: unknown }) => (m.type === 'chat' ? `auto/${String(m.id).slice(String(m.id).lastIndexOf('/') + 1)}` : undefined) }
  const out = mapEntries({ reg, matcher: registryMatcher(reg) }, def, [
    { id: 'cc/claude-fable-5-1', type: 'chat' }, { id: 'orcarouter/anthropic/claude-fable-5.1', type: 'chat' },
    { id: 'codex/gpt-5', type: 'chat' }, { id: 'codex/gpt-5-image', type: 'image' }, { id: 'cc/unknown-model', type: 'chat' },
  ])
  assert.deepEqual([...out.rows].filter(([id]) => id.startsWith('auto/')).map(([id, r]) => [id, r.model]), [['auto/claude-fable-5-1', 'anthropic/claude-fable-5.1'], ['auto/claude-fable-5.1', 'anthropic/claude-fable-5.1'], ['auto/gpt-5', 'openai/gpt-5']])
  assert.deepEqual(out.unmapped, ['codex/gpt-5-image', 'cc/unknown-model']) // nothing added to the unmapped list
  // Both spellings of the auto id are one id; every provider's id is a variant of it.
  assert.deepEqual([...mainIds(out.rows, reg)].filter(([, main]) => main !== 'auto/claude-fable-5-1' && main !== 'auto/gpt-5'), [])
  assert.equal(mainIds(out.rows, reg).get('cc/claude-fable-5-1'), 'auto/claude-fable-5-1')
  // Two providers whose same bare id is two different models: no auto row.
  const clash = mapEntries({ reg, matcher: registryMatcher(reg) }, { also: () => 'auto/x' }, [{ id: 'gpt-5' }, { id: 'gpt-5-mini' }])
  assert.equal(clash.rows.has('auto/x'), false)
})

test("an id nothing maps takes the row of the host's own id it is filed under", () => {
  const reg = new Registry({ 'deepseek/deepseek-v4.1-flash-1017': {}, 'deepseek/deepseek-v4-flash': {}, 'deepseek/deepseek-v4-flash-0731': {}, 'moonshotai/kimi-k3': {} })
  const def = { group: (m: Record<string, unknown>) => m.group as string | undefined }
  const out = mapEntries({ reg, matcher: registryMatcher(reg) }, def, [
    { id: 'deepseek-v4.1-flash-1017' }, { id: 'deepseek-v4-flash' }, { id: 'kimi-k3' },
    { id: 'kc/k3', group: 'kimi-k3' },
    { id: 'fw/deepseek-v4p1-flash-1017', group: 'deepseek-v4.1-flash-1017' },
    { id: 'mm/DeepSeek-Flash', group: 'deepseek-v4.1-flash-1017' }, // undated: may serve a later checkpoint by now
    { id: 'ali/deepseek-v4-flash-0731', group: 'deepseek-v4-flash' }, // its own id says more than the group
    { id: 'cmc/deepseek-v4-flash-fast', group: 'deepseek-v4-flash' }, // a tier the model lacks
    { id: 'x/unknown', group: 'nothing-maps-this' },
  ])
  assert.equal(out.rows.get('kc/k3')?.model, 'moonshotai/kimi-k3')
  assert.equal(out.rows.get('fw/deepseek-v4p1-flash-1017')?.model, 'deepseek/deepseek-v4.1-flash-1017')
  assert.equal(out.rows.get('ali/deepseek-v4-flash-0731')?.model, 'deepseek/deepseek-v4-flash-0731')
  assert.deepEqual(out.unmapped, ['mm/DeepSeek-Flash', 'cmc/deepseek-v4-flash-fast', 'x/unknown'])
  // Filed under an id of the same model: that id is its main one, even when the words don't show it.
  assert.deepEqual([...out.groups], [['kc/k3', 'kimi-k3'], ['fw/deepseek-v4p1-flash-1017', 'deepseek-v4.1-flash-1017']])
  assert.deepEqual([...mainIds(out.rows, reg, Object.fromEntries(out.groups))].filter(([id]) => id.includes('/')), [['kc/k3', 'kimi-k3'], ['fw/deepseek-v4p1-flash-1017', 'deepseek-v4.1-flash-1017']])
})

test("InferHub's aliases, from the data its pricing page embeds", () => {
  const data = JSON.stringify({ aliases: [{ alias: 'deepseek-v4.1-flash-1017', label: 'a "quoted] label', members: [{ upstreamPrefix: 'mm', upstreamModelId: 'DeepSeek-Flash' }] }], after: [1] })
  const page = `<script>self.__next_f.push([1,${JSON.stringify('3:' + data.slice(0, 40))}])</script><script>self.__next_f.push([1,${JSON.stringify(data.slice(40))}])</script>`
  assert.deepEqual([...inferhubAliases(page)], [['mm/DeepSeek-Flash', 'deepseek-v4.1-flash-1017']])
  assert.throws(() => inferhubAliases('<html>redesigned</html>'), ShapeError)
})

test('pin guess', () => {
  assert.equal(guessPin('jev-latest'), 'floating')
  assert.equal(guessPin('mistral-large-latest'), 'floating')
  assert.equal(guessPin('jev-1.14.0'), 'pinned')
})

test('rows file round-trips, review rows included', () => {
  const f: RowsFile = {
    rows: new Map([['moonshotai/Kimi-K3', { model: 'moonshotai/kimi-k3', pin: 'pinned', quant: 'fp8' }], ['a"b', { model: '~typesafe/jev-latest', pin: 'floating' }]]),
    review: new Map([['moonshotai/kimi-k3:openrouter', { model: 'moonshotai/kimi-k3', pin: 'pinned', reason: 'model id is OpenRouter-only (decart)' }]]),
  }
  const text = formatRows(['header'], f)
  const back = readRowsText(text)
  assert.deepEqual(back.rows, f.rows)
  assert.deepEqual(back.review, f.review)
  assert.equal(formatRows(['header'], back), text)
})

test('catalog: routers excluded, renames remembered, modalities kept', () => {
  const v1 = toCatalog([
    { id: 'openrouter/auto', canonical_slug: 'openrouter/auto' },
    { id: 'typesafe/jev-router', canonical_slug: 'typesafe/jev-router' },
    { id: 'mongodb/rerank-3', canonical_slug: 'voyageai/rerank-3-20260930', architecture: { input_modalities: ['text'], output_modalities: ['rerank'] } },
    { id: '~typesafe/jev-latest', canonical_slug: '~typesafe/jev-latest' },
  ])
  assert.equal(v1['openrouter/auto'], undefined)
  assert.equal(v1['typesafe/jev-router'], undefined)
  assert.equal(toCatalog([], { 'typesafe/jev-router': { permaslug: 'typesafe/jev-router' } })['typesafe/jev-router'], undefined) // not kept as delisted
  assert.deepEqual(v1['mongodb/rerank-3']?.output, ['rerank'])
  assert.equal(v1['~typesafe/jev-latest']?.floating, true)
  const v2 = toCatalog([{ id: 'voyageai/rerank-3', canonical_slug: 'voyageai/rerank-3-20260930' }], v1)
  assert.deepEqual(v2['voyageai/rerank-3']?.formerly, ['mongodb/rerank-3'])
  const reg = new Registry(v2)
  assert.equal(reg.resolve('auto'), undefined)
  assert.equal(reg.explicit('mongodb/rerank-3'), 'voyageai/rerank-3')
})

test('pin must agree with the model id', () => {
  const p: string[] = []
  readRowsText('["kimi-latest"]\nmodel = "moonshotai/kimi-k3"\npin = "floating"\n\n["x"]\nmodel = "~moonshotai/kimi-latest"\npin = "pinned"\n\n["y"]\nmodel = "~moonshotai/kimi-latest"\n', p, { requirePin: false })
  assert.equal(p.length, 2)
  assert.equal(readRowsText('["y"]\nmodel = "~moonshotai/kimi-latest"\n', [], { requirePin: false }).rows.get('y')?.pin, 'floating')
})

test('served.txt round-trips and maps like a /models list', () => {
  const text = formatServed(['Native ids h serves.'], ['kimi-k3', 'chroma', 'kimi-k3'])
  assert.equal(text, '# Native ids h serves.\nchroma\nkimi-k3\n')
  assert.deepEqual(readServedText(text), ['chroma', 'kimi-k3'])
  const reg = new Registry({ 'moonshotai/kimi-k3': {} }, new Map())
  const matcher = new Matcher()
  matcher.add('moonshotai/kimi-k3', 'moonshotai/kimi-k3')
  const out = mapEntries({ reg, matcher }, undefined, readServedText(text).map((id) => ({ id })))
  assert.deepEqual(out.rows.get('kimi-k3'), { model: 'moonshotai/kimi-k3', pin: 'pinned' })
  assert.deepEqual(out.unmapped, ['chroma'])
})

test('a floating row takes its current checkpoint from lower sources, without a conflict', () => {
  const rows = (o: Record<string, [string, 'pinned' | 'floating']>): RowsFile => ({ rows: new Map(Object.entries(o).map(([k, [model, pin]]) => [k, { model, pin }])), review: new Map() })
  const files: HostFiles = new Map([['api.deepseek.com', new Map([
    ['manual', rows({ 'deepseek-flash': ['~deepseek/deepseek-flash-latest', 'floating'] })],
    ['openrouter', rows({ 'deepseek-flash': ['deepseek/deepseek-v4.1-flash-1017', 'pinned'] })],
    ['modelsdev', rows({ 'deepseek-flash': ['deepseek/deepseek-v4.1-flash', 'pinned'] })],
  ])]])
  const { rows: merged, conflicts } = merge(files)
  const r = merged.get('api.deepseek.com')!.get('deepseek-flash')!
  assert.equal(r.model, '~deepseek/deepseek-flash-latest')
  assert.equal(r.current, 'deepseek/deepseek-v4.1-flash-1017') // highest lower source
  assert.equal(conflicts.length, 1) // models.dev still disagrees with OpenRouter about which checkpoint
  assert.deepEqual(conflicts[0]!.others, [{ source: 'modelsdev', model: 'deepseek/deepseek-v4.1-flash' }])
})

test('the newest checkpoint of a model wins a conflict, except over a person', () => {
  const rows = (o: Record<string, string>): RowsFile => ({ rows: new Map(Object.entries(o).map(([k, model]) => [k, { model, pin: 'pinned' as const }])), review: new Map() })
  const dates = catalogDates({
    'deepseek/deepseek-v4-pro': { permaslug: 'deepseek/deepseek-v4-pro-20260423' },
    'deepseek/deepseek-v4-pro-0813': { permaslug: 'deepseek/deepseek-v4-pro-20260813' },
    'ling/ling-3.1-flash': { permaslug: 'ling/ling-3.1-flash-20261002' },
    'openai/gpt-4o-mini': { permaslug: 'openai/gpt-4o-mini' },
  })
  assert.equal(dates('ling/ling-3.1-flash-1019'), '20261019') // year from the undated checkpoint
  assert.equal(dates('openai/gpt-4o-mini-2024-07-18'), '20240718')
  assert.equal(dates('mistralai/mistral-large-2407'), undefined) // not a month and day
  const files: HostFiles = new Map([['h', new Map<Source, RowsFile>([
    ['sync', rows({ pro: 'deepseek/deepseek-v4-pro', ling: 'ling/ling-3.1-flash', mini: 'openai/gpt-4o-mini-2024-07-18', other: 'deepseek/deepseek-v4-pro' })],
    ['modelsdev', rows({ pro: 'deepseek/deepseek-v4-pro-0813', ling: 'ling/ling-3.1-flash-1019', mini: 'openai/gpt-4o-mini', other: 'deepseek/deepseek-v4-flash-0731' })],
  ])], ['p', new Map<Source, RowsFile>([
    ['manual', rows({ pro: 'deepseek/deepseek-v4-pro' })],
    ['modelsdev', rows({ pro: 'deepseek/deepseek-v4-pro-0813' })],
  ])]])
  const { rows: merged, conflicts } = merge(files, dates)
  const h = merged.get('h')!
  assert.deepEqual([h.get('pro')!.model, h.get('pro')!.source], ['deepseek/deepseek-v4-pro-0813', 'modelsdev'])
  assert.equal(h.get('ling')!.model, 'ling/ling-3.1-flash-1019')
  assert.equal(h.get('mini')!.model, 'openai/gpt-4o-mini-2024-07-18') // the undated one's date isn't known
  assert.equal(h.get('other')!.model, 'deepseek/deepseek-v4-pro') // another model: precedence
  assert.equal(merged.get('p')!.get('pro')!.model, 'deepseek/deepseek-v4-pro')
  // Still listed as conflicts, saying why the chosen row isn't the top source.
  assert.deepEqual(conflicts.find((c) => c.host === 'h' && c.id === 'pro'), { host: 'h', id: 'pro', chosen: { source: 'modelsdev', model: 'deepseek/deepseek-v4-pro-0813', note: 'newest checkpoint' }, others: [{ source: 'sync', model: 'deepseek/deepseek-v4-pro' }] })
  assert.equal(conflicts.length, 5)
})

test('catalog: a variant-only OpenRouter id becomes its plain id', () => {
  const m = (id: string, slug: string, name: string) => ({ id, canonical_slug: slug, name }) as Parameters<typeof toCatalog>[0][number]
  const c = toCatalog([m('nvidia/rerank-vl:free', 'nvidia/rerank-vl', 'NVIDIA: Rerank VL (free)'), m('a/x', 'a/x-1', 'X'), m('a/x:free', 'a/x-1', 'X (free)')])
  assert.deepEqual(c['nvidia/rerank-vl'], { permaslug: 'nvidia/rerank-vl', name: 'NVIDIA: Rerank VL', formerly: ['nvidia/rerank-vl:free'] })
  assert.equal(c['nvidia/rerank-vl:free'], undefined)
  assert.ok(c['a/x'] && !c['a/x:free']) // plain id listed: variant dropped as before
  const f = toCatalog([m('~r/flint-latest:free', '~r/flint-latest', 'Flint Latest (free)'), m('~a/y-latest', '~a/y-latest', 'Y'), m('~a/y-latest:tee', '~a/y-latest', 'Y (tee)')])
  assert.deepEqual(f['~r/flint-latest'], { name: 'Flint Latest', floating: true })
  assert.ok(f['~a/y-latest'] && !f['~r/flint-latest:free'] && !f['~a/y-latest:tee'])
})

test('routing decorations are not part of the model', () => {
  assert.equal(undecorate('amazon/anthropic.claude-opus-4-7@eu'), 'amazon/anthropic.claude-opus-4-7')
  assert.equal(undecorate('azure/gpt-5.1@swedencentral'), 'azure/gpt-5.1')
  assert.equal(undecorate('claude-opus-4.7[1m]'), 'claude-opus-4.7')
  assert.equal(undecorate('anthropic.claude-haiku-4-5-20251001-v1:0'), 'anthropic.claude-haiku-4-5-20251001')
  assert.equal(undecorate('claude-sonnet-4-5@20250929'), 'claude-sonnet-4-5@20250929') // a version pin stays
  const m = new Matcher()
  m.add('anthropic/claude-opus-4.7', 'anthropic/claude-opus-4.7')
  assert.equal(m.match(['amazon/anthropic.claude-opus-4-7@eu'])?.model, 'anthropic/claude-opus-4.7')
  // The operation a media host sells separately is not part of the model either.
  assert.equal(undecorate('seedance-2-0-text-to-video-basic'), 'seedance-2-0')
  assert.equal(undecorate('wan-2.7-t2v'), 'wan-2.7')
  assert.equal(undecorate('grok-imagine-1-5-image-to-video-private'), 'grok-imagine-1-5')
  assert.equal(undecorate('wan-2-7-text-to-image'), 'wan-2-7-text-to-image') // Wan's image model is another model
  assert.equal(undecorate('Wan 2.7 (image-to-video)'), 'Wan 2.7')
  assert.equal(undecorate('Kling O3 Standard Text-to-Video'), 'Kling O3 Standard')
  assert.equal(undecorate('kling-v4-video-to-video'), 'kling-v4')
})

test("a host's own spellings map with their operations, and endpoints only to a model making that", () => {
  const reg = new Registry({ 'openai/o3-pro': { name: 'o3 Pro' } } as never, new Map([['kwaivgi/kling-o3-pro', { aliases: [], surplusLegacy: [] }]]))
  const def = { aliases: { 'fal-ai/kling-video/o3/pro': 'kwaivgi/kling-o3-pro' } }
  const out = mapEntries({ reg, matcher: registryMatcher(reg), outputOf: () => ['video'] }, def, [{ id: 'fal-ai/kling-video/o3/pro/text-to-video' }, { id: 'fal-ai/kling-video/o3/pro/image-to-video' }, { id: 'fal-ai/kling-video/o3/pro/edit' }])
  assert.deepEqual([...out.rows].map(([id, r]) => [id, r.model, r.operation]), [['fal-ai/kling-video/o3/pro/text-to-video', 'kwaivgi/kling-o3-pro', undefined], ['fal-ai/kling-video/o3/pro/image-to-video', 'kwaivgi/kling-o3-pro', 'image-to-video']])
})

test('a dotted version matches without its "v"; a lone "v1" does not', () => {
  const reg = new Registry({ 'x-ai/grok-imagine-image-2.0': { name: 'Grok Imagine Image 2.0' }, 'kwaivgi/kling-v4.0': { name: 'Kling V4' }, 'amazon/rerank-v1': { name: 'Rerank 1.0' } } as never)
  const m = registryMatcher(reg)
  assert.equal(m.match(['x-ai/grok-imagine-image-v2.0'])?.model, 'x-ai/grok-imagine-image-2.0')
  assert.equal(m.match(['klingai/kling-4.0'])?.model, 'kwaivgi/kling-v4.0')
  assert.equal(m.match(['voyage/rerank-1']), undefined)
})

test('fine-tunes and host variants are not their base model', () => {
  assert.equal(tierMismatch('deepseek-v4.1-flash-1017-abliterated', 'deepseek/deepseek-v4.1-flash-1017'), 'uncensored')
  assert.equal(tierMismatch('glm-4.7:web', 'z-ai/glm-4.7'), 'web')
  assert.equal(tierMismatch('minimax/minimax-m2.1-lightning', 'minimax/minimax-m2.1'), 'lightning')
  assert.equal(tierMismatch('nvidia/nemotron-3.5-lightning', 'nvidia/nemotron-3.5-lightning'), undefined)
  assert.equal(tierMismatch('kimi-k3.1-pro-prime', 'moonshotai/kimi-k3.1-pro'), 'prime')
  // Reasoning switched off, however it is spelled; "nano" and a model's own name are not that.
  for (const id of ['glm-5.1-non-thinking', 'Qwen3-Coder-Next-FP8-no-thinking', 'gemini-2.5-flash-nothink', 'grok-4-nonreasoning', 'x_no_reasoning'])
    assert.equal(tierMismatch(id, 'a/' + id.replace(/[-_]no.*$/i, '')), 'non', id)
  assert.equal(tierMismatch('gpt-5-nano-thinking', 'openai/gpt-5-nano-thinking'), undefined)
  assert.equal(tierMismatch('kimi-k2-thinking', 'moonshotai/kimi-k2-thinking'), undefined)
})

test('an undated name one host resolves to a checkpoint is not evidence for others', () => {
  assert.equal(undatedAlias('deepseek-r1', 'deepseek/deepseek-r1-0528'), true)
  assert.equal(undatedAlias('deepseek-ai/DeepSeek-R1-0528', 'deepseek/deepseek-r1-0528'), false)
  assert.equal(undatedAlias('deepseek41-flash-20261017', 'deepseek/deepseek-v4.1-flash-1017'), false)
  assert.equal(undatedAlias('parasail-glm-53', 'z-ai/glm-5.3'), false)
})

test('host sync: mirrors, router prefixes, floating names, display-name tiers', () => {
  const reg = new Registry({ 'sakana/fugu-max': {}, 'qwen/qwen3.6-plus': {}, '~typesafe/jev-latest': { floating: true } }, new Map())
  const matcher = new Matcher()
  for (const id of ['sakana/fugu-max', 'qwen/qwen3.6-plus']) matcher.add(id, id)
  const ctx = { reg, matcher }
  // A declared mirror takes the upstream's row, even where matching alone would differ.
  const upstream = new Map([['qwen-3-6-plus', { model: 'venice/qwen3.6-plus-uncensored', pin: 'pinned' as const }]])
  assert.equal(mapEntries(ctx, undefined, [{ id: 'qwen-3-6-plus' }], undefined, undefined, upstream).rows.get('qwen-3-6-plus')?.model, 'venice/qwen3.6-plus-uncensored')
  // Without it, the display name's "Uncensored" keeps the heuristic match off the base model.
  const def = { name: (m: Record<string, unknown>) => m.name as string }
  assert.deepEqual(mapEntries(ctx, def, [{ id: 'qwen-3-6-plus', name: 'Qwen 3.6 Plus Uncensored' }]).unmapped, ['qwen-3-6-plus'])
  assert.equal(mapEntries(ctx, undefined, [{ id: 'qwen-3-6-plus' }]).rows.get('qwen-3-6-plus')?.model, 'qwen/qwen3.6-plus')
  const out = mapEntries(ctx, undefined, [{ id: 'vercel-ai-gateway/sakana/fugu-max' }, { id: 'jev-latest' }])
  assert.equal(out.rows.get('vercel-ai-gateway/sakana/fugu-max')?.model, 'sakana/fugu-max')
  assert.deepEqual(out.rows.get('jev-latest'), { model: '~typesafe/jev-latest', pin: 'floating' })
})

test('web-search offers and service tiers stay unmapped', () => {
  assert.equal(splitVariant('glm-5.1:web'), undefined)
  assert.equal(splitVariant('anthropic/claude-haiku-5.5:batch'), undefined)
  assert.equal(splitVariant('google/gemma-4-31b-it:free'), undefined) // a free tier is the model
  const reg = new Registry({ 'z-ai/glm-5.1': {} }, new Map())
  const matcher = new Matcher()
  matcher.add('z-ai/glm-5.1', 'z-ai/glm-5.1')
  const out = mapEntries({ reg, matcher }, undefined, [{ id: 'glm-5.1:web' }, { id: 'glm-5.1:batch' }, { id: 'glm-5.1:free:web' }])
  assert.deepEqual(out.unmapped, ['glm-5.1:web', 'glm-5.1:batch', 'glm-5.1:free:web'])
})

test('a media operation is its model, on a row with operation; reasoning modes are the model too', () => {
  // The id names the operation; text-to-video and generation are the model itself.
  assert.equal(operationOf('seedance-2-0-image-to-video-basic'), 'image-to-video')
  assert.equal(operationOf('minimax-h3-enhanced-reference-to-video'), 'enhanced-reference-to-video')
  assert.equal(operationOf('gpt-image-2/edit'), 'edit')
  assert.equal(operationOf('wan-2.7-i2v'), 'image-to-video')
  assert.equal(operationOf('grok-imagine-video-to-video-private'), 'edit')
  assert.equal(operationOf('seedance-2-0-text-to-video-basic'), undefined)
  assert.equal(operationOf('wan-2.7-t2v'), undefined)
  assert.equal(operationOf('Wan 2.7 (reference-to-video)'), 'reference-to-video') // blazeapi's ids are display names
  assert.equal(operationOf('Wan 2.6 Flash Image-to-Video'), 'image-to-video')
  assert.equal(operationOf('Kling O3 Standard Text-to-Video'), undefined)
  assert.equal(operationFor('nano-banana-pro-edit', 'google/gemini-3-pro-image-preview'), 'edit')
  assert.equal(operationFor('k3-edit', 'krea/k3-edit'), undefined) // the model is the edit model
  const reg = new Registry({ 'z-ai/glm-5.1': {}, 'bytedance/seedance-2.0': {} }, new Map())
  const matcher = new Matcher()
  matcher.add('seedance-2.0', 'bytedance/seedance-2.0')
  matcher.add('glm-5.1', 'z-ai/glm-5.1')
  const listed = [
    { id: 'seedance-2.0-image-to-video' }, { id: 'seedance-2.0-t2v' },
    // The list says what a bare id is (uncensored.com: "Seedance 2.0 I2V").
    { id: 'seedance-2.0', op: 'image-to-video' },
    // Models reason by default: ":thinking" is the model; reasoning switched off is not.
    { id: 'glm-5.1:thinking' }, { id: 'glm-5.1-non-thinking' }, { id: 'glm-5.1-non-thinking:web' },
  ]
  const out = mapEntries({ reg, matcher }, { operation: (m) => m.op as string | undefined }, listed)
  assert.deepEqual(out.rows.get('seedance-2.0-image-to-video'), { model: 'bytedance/seedance-2.0', pin: 'pinned', operation: 'image-to-video' })
  assert.deepEqual(out.rows.get('seedance-2.0-t2v'), { model: 'bytedance/seedance-2.0', pin: 'pinned' })
  assert.equal(out.rows.get('seedance-2.0')?.operation, 'image-to-video')
  assert.equal(out.rows.get('glm-5.1:thinking')?.model, 'z-ai/glm-5.1')
  assert.deepEqual(out.unmapped, ['glm-5.1-non-thinking', 'glm-5.1-non-thinking:web'])
  // Also when model-aliases.toml names the id: "runway-gen4-5" is Venice's image-to-video of Gen-4.5.
  const reg2 = new Registry({ 'runway/gen-4.5': {} }, new Map([['runway/gen-4.5', { aliases: [], surplusLegacy: ['runway-gen4-5'] }]]))
  const one = mapEntries({ reg: reg2, matcher: new Matcher() }, { operation: (m) => m.op as string | undefined }, [{ id: 'runway-gen4-5', op: 'image-to-video' }])
  assert.deepEqual(one.rows.get('runway-gen4-5'), { model: 'runway/gen-4.5', pin: 'pinned', operation: 'image-to-video' })
})

test('a free tier is the model itself, on a row marked free', () => {
  assert.ok(isFree('google/gemma-4-31b-it:free') && isFree('glm-4.7-flash-free') && isFree('free/kimi-k3'))
  assert.ok(!isFree('auto/google/gemma-4-31b-it/cloud-act-free')) // lowrouter's routing policy, not a price
  assert.ok(!isFree('jailbreak-free-assistant') && !isFree('freepik/mystic'))
  assert.equal(undecorate('claude-haiku-5-5:free[1m]'), 'claude-haiku-5-5')
  assert.ok(isFree('claude-haiku-5-5:free[1m]'))
  const reg = new Registry({ 'z-ai/glm-5.1': {}, 'google/gemma-4-31b-it': {} }, new Map())
  const matcher = new Matcher()
  matcher.add('z-ai/glm-5.1', 'z-ai/glm-5.1')
  matcher.add('google/gemma-4-31b-it', 'google/gemma-4-31b-it')
  const out = mapEntries({ reg, matcher }, undefined, [{ id: 'glm-5.1:free' }, { id: 'free/glm-5.1' }, { id: 'gemma-4-31b-it-free' }, { id: 'glm-5.1' }])
  assert.deepEqual(out.rows.get('glm-5.1:free'), { model: 'z-ai/glm-5.1', pin: 'pinned', free: true })
  assert.deepEqual(out.rows.get('free/glm-5.1'), { model: 'z-ai/glm-5.1', pin: 'pinned', free: true })
  assert.deepEqual(out.rows.get('gemma-4-31b-it-free'), { model: 'google/gemma-4-31b-it', pin: 'pinned', free: true })
  assert.deepEqual(out.rows.get('glm-5.1'), { model: 'z-ai/glm-5.1', pin: 'pinned' })
  // A row can't name a free tier as its model, and free round-trips.
  const problems: string[] = []
  readRowsText('["x:free"]\nmodel = "a/x:free"\npin = "pinned"\n', problems)
  assert.equal(problems.length, 1)
  const f = readRowsText('["x:free"]\nmodel = "a/x"\npin = "pinned"\nfree = true\n')
  assert.deepEqual(f.rows.get('x:free'), { model: 'a/x', pin: 'pinned', free: true })
  assert.equal(readRowsText(formatRows([], f)).rows.get('x:free')?.free, true)
})

test('paginated lists: a cursor, or a page number until "total" is covered', () => {
  assert.equal(nextCursor({ has_more: true, next_cursor: 'Mg' }, 'https://api.fal.ai/v1/models?limit=500'), 'https://api.fal.ai/v1/models?limit=500&cursor=Mg')
  assert.equal(nextCursor({ has_more: false, next_cursor: null }, 'https://api.fal.ai/v1/models?limit=500'), undefined)
  assert.equal(nextCursor({ has_more: true }, 'https://api.fal.ai/v1/models?limit=500'), undefined)
  assert.equal(nextPage({ page: 1, page_size: 200, total: 1221 }, 'https://wavespeed.ai/api/models?page=1&page_size=200'), 'https://wavespeed.ai/api/models?page=2&page_size=200')
  assert.equal(nextPage({ page: 7, page_size: 200, total: 1221 }, 'https://wavespeed.ai/api/models?page=7&page_size=200'), undefined)
  assert.equal(nextPage({ items: [] }, 'https://x/api/models'), undefined)
  // No "total": an empty page is the last one.
  assert.equal(nextPage({ page: 3, page_size: 200, items: [{ a: 1 }] }, 'https://x/api/models?page=3&page_size=200'), 'https://x/api/models?page=4&page_size=200')
  assert.equal(nextPage({ page: 3, page_size: 200, items: [] }, 'https://x/api/models?page=3&page_size=200'), undefined)
})

test('a deeper id: the last two segments as one name, and no bare last segment without a digit', () => {
  const forms = normalizedForms('fal-ai/flux-2-max/edit')
  assert.ok(forms.includes('flux2maxedit') && !forms.includes('edit'), forms.join())
  // "<model>/<endpoint>": what the endpoint does may be another model's name.
  assert.ok(normalizedForms('black-forest-labs/flux-3/video-upscale').includes('flux3videoupscale'))
  assert.ok(!normalizedForms('black-forest-labs/flux-3/video-upscale').includes('videoupscale'))
  assert.ok(normalizedForms('google/lyria-3-pro/music').includes('lyria3promusic'))
  // The "v" of a version is not part of the name: "wan/v2.7" is "wan-2.7".
  assert.ok(normalizedForms('fal-ai/wan/v2.7').includes('wan27'))
  // In "<prefix>/<model>" ids the last segment alone still names the model.
  assert.deepEqual(normalizedForms('fal-ai/flux-2-pro'), ['flux2pro', 'falaiflux2pro'])
  assert.deepEqual(normalizedForms('deepseek/deepseek-v3'), ['deepseekv3', 'deepseekdeepseekv3'])
})

test('a router prefix: the last two segments, as a vendor and model or an exact id', () => {
  const reg = new Registry({ 'sakana/fugu-max': {}, 'deepseek/deepseek-v4.1-flash': {}, 'moonshotai/kimi-k3': {} })
  assert.equal(reg.ofTail('sakana/fugu-max'), 'sakana/fugu-max')
  // models.dev's vendor spelling in front of the model's short name.
  assert.equal(reg.ofTail('deepseek/deepseek-v4.1-flash'), 'deepseek/deepseek-v4.1-flash')
  assert.equal(reg.ofTail('moonshot/kimi-k3'), 'moonshotai/kimi-k3')
  // "<model>/<endpoint>" and a bare name are not a router's prefix.
  assert.equal(reg.ofTail('lyria-3-pro/music'), undefined)
  assert.equal(reg.ofTail('kimi-k3'), undefined)
})

test('host sync: a video endpoint is not a text model, and an edit endpoint names the model in front', () => {
  const reg = new Registry({
    'openai/o3-pro': { input: ['text'], output: ['text'] },
    'openai/gpt-image-2': { input: ['text'], output: ['image'] },
    'alibaba/wan-2.7': { input: ['image', 'text'], output: ['video'] },
    'alibaba/wan-2.7-image': { input: ['text'], output: ['image'] },
  }, new Map([['qwen/qwen-image', { aliases: [], surplusLegacy: [] }], ['pixverse/pixverse-c1', { aliases: [], surplusLegacy: [] }]]))
  const matcher = registryMatcher(reg)
  const fal = { modalities: (m: Record<string, unknown>) => categoryModalities(m.category) }
  // fal's "kling-video/o3/pro" is a video endpoint: not OpenRouter's o3-pro, loose as the name is.
  assert.equal(mapEntries({ reg, matcher }, undefined, [{ id: 'fal-ai/kling-video/o3/pro/text-to-video' }]).rows.get('fal-ai/kling-video/o3/pro/text-to-video')?.model, 'openai/o3-pro')
  assert.deepEqual(mapEntries({ reg, matcher }, fal, [{ id: 'fal-ai/kling-video/o3/pro/text-to-video', category: 'text-to-video' }]).unmapped, ['fal-ai/kling-video/o3/pro/text-to-video'])
  // "<model>/edit" and "<model>/text-to-image" name the model in front, when it returns that.
  assert.deepEqual(mapEntries({ reg, matcher }, undefined, [{ id: 'openai/gpt-image-2/edit' }]).rows.get('openai/gpt-image-2/edit'), { model: 'openai/gpt-image-2', pin: 'pinned', operation: 'edit' })
  assert.equal(mapEntries({ reg, matcher }, undefined, [{ id: 'fal-ai/openai/gpt-image-2/text-to-image' }]).rows.get('fal-ai/openai/gpt-image-2/text-to-image')?.model, 'openai/gpt-image-2')
  // "<model>/transition" too; a model OpenRouter does not describe needs a host's word for it.
  assert.deepEqual(mapEntries({ reg, matcher }, undefined, [{ id: 'fal-ai/pixverse/c1/transition' }]).unmapped, ['fal-ai/pixverse/c1/transition'])
  assert.equal(mapEntries({ reg, matcher, outputOf: () => ['video'] }, undefined, [{ id: 'fal-ai/pixverse/c1/transition' }]).rows.get('fal-ai/pixverse/c1/transition')?.operation, 'transition')
  // A host's text-to-image of a video model is another model (Wan 2.7's image model).
  assert.deepEqual(mapEntries({ reg, matcher }, undefined, [{ id: 'wavespeed-ai/wan-2.7/text-to-image' }]).unmapped, ['wavespeed-ai/wan-2.7/text-to-image'])
  assert.deepEqual(mapEntries({ reg, matcher }, fal, [{ id: 'fal-ai/wan/v2.7/text-to-image', category: 'text-to-image' }]).unmapped, ['fal-ai/wan/v2.7/text-to-image'])
  // A model OpenRouter does not describe: what hosts say it returns decides.
  assert.deepEqual(mapEntries({ reg, matcher }, undefined, [{ id: 'fal-ai/qwen-image/edit' }]).unmapped, ['fal-ai/qwen-image/edit'])
  const image = { outputOf: (m: string) => (m.startsWith('qwen/') ? ['image'] : undefined) }
  assert.deepEqual(mapEntries({ reg, matcher, ...image }, undefined, [{ id: 'fal-ai/qwen-image/edit' }]).rows.get('fal-ai/qwen-image/edit'), { model: 'qwen/qwen-image', pin: 'pinned', operation: 'edit' })
  assert.deepEqual(mapEntries({ reg, matcher, outputOf: () => ['video'] }, undefined, [{ id: 'fal-ai/qwen-image/edit' }]).unmapped, ['fal-ai/qwen-image/edit'])
  // A loose match the list's category contradicts: fal files MMAudio V2 under video-to-video.
  const audio = new Registry({}, new Map([['venice/mmaudio-v2', { aliases: [], surplusLegacy: [] }]]))
  const out = mapEntries({ reg: audio, matcher: registryMatcher(audio), outputOf: () => ['audio'] }, fal, [{ id: 'fal-ai/mmaudio-v2', category: 'video-to-video' }])
  assert.deepEqual(out.unmapped, ['fal-ai/mmaudio-v2'])
})

test('resellers: closed-weight models from two labs, or declared', () => {
  const catalog = { 'anthropic/claude-x': { permaslug: 'a' }, 'openai/gpt-x': { permaslug: 'b' }, 'deepseek/open-x': { permaslug: 'c', hf: 'deepseek-ai/open-x' } }
  const hosts = new Map<string, string[]>([
    ['gateway', ['anthropic/claude-x', 'openai/gpt-x:thinking', 'deepseek/open-x']],
    ['maker', ['anthropic/claude-x']],
    ['gpus', ['deepseek/open-x']],
    ['router', ['deepseek/open-x']],
  ])
  assert.deepEqual([...resellers(hosts, catalog, (h) => h === 'router')].sort(), ['gateway', 'router'])
})

test('limits: a host list entry, and sources merged field by field', () => {
  assert.deepEqual(listedLimits({ id: 'a', context_length: 131072, max_output_tokens: '8192' }), { context: 131072, max_output: 8192 })
  assert.deepEqual(listedLimits({ id: 'b', top_provider: { context_length: 65536, max_completion_tokens: null } }), { context: 65536 })
  assert.deepEqual(listedLimits({ id: 'c', model_spec: { availableContextTokens: 32768 } }), { context: 32768 })
  assert.equal(listedLimits({ id: 'd', context_length: 0, max_tokens: 'lots' }), undefined)
  const of = mergeLimits([{ h: { x: { max_output: 4096 } } }, { h: { x: { context: 8192, max_output: 2048 } } }])
  assert.deepEqual(of('h', 'x'), { context: 8192, max_output: 4096 })
  assert.equal(of('h', 'y'), undefined)
})

test('limits: what most hosts say, max output from the hosts that agree on context', () => {
  const big = { context: 1048576, max_output: 943718 }
  const small = { context: 262144, max_output: 81920 }
  assert.deepEqual(voteLimits([big, big, small, small, { context: 262144 }]), small)
  assert.deepEqual(voteLimits([{ context: 32768 }, { context: 60000, max_output: 60000 }]), { context: 32768 })
  assert.equal(voteLimits([]), undefined)
})
