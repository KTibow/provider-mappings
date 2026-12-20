/**
 * Which hosts resell other providers rather than run models themselves.
 *
 * A host selling closed-weight models from two or more labs can't be serving them
 * all itself (clouds licensed to are the exception, and lose little by it).
 * "Closed-weight" is a model in OpenRouter's catalog without a Hugging Face id.
 * Routers that list only open-weight models are declared in sync/host-config.ts
 * (`resells`).
 */
import type { Catalog } from './models.ts'

export function resellers(models: Map<string, Iterable<string>>, catalog: Catalog, declared: (host: string) => boolean = () => false): Set<string> {
  const out = new Set<string>()
  for (const [host, ids] of models) {
    if (declared(host)) {
      out.add(host)
      continue
    }
    const labs = new Set<string>()
    for (const id of ids) {
      const base = id.split(':')[0]!
      const c = catalog[base]
      if (c && !c.hf && !c.floating && !base.startsWith('~') && !base.startsWith('openrouter/')) labs.add(base.split('/')[0]!)
    }
    if (labs.size >= 2) out.add(host)
  }
  return out
}
