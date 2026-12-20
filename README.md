# provider-mappings

Which API host serves which model, and under which native model id.

`api.together.xyz` calls Kimi K3 `moonshotai/Kimi-K3`; `api.moonshot.ai` calls it
`kimi-k3`; `api.fireworks.ai` calls it `accounts/fireworks/models/kimi-k3`. This
repository records that as plain TOML, keeps it current with hourly syncs, and
publishes merged JSON.

## Use it

The published site is the website link in this repository's sidebar. The data is
at `model-hosts.json` and `models.json` under it (the other files below sit next to
them).

The site has two searchable views, a list on the left and the open page beside it:
- **Models**: the model's reference price, then a line per host with the id to
  send. A host's other ids for the model sit on the same line as chips: narrowed
  ids (`alibaba/…`, `…@eu`), its free tier, a reasoning mode. Click any id to copy it.
- **Hosts**: a line per model the host serves, in the same form.

To view it locally, run `pnpm preview`.

`model-hosts.json` maps host → native id → model:

```jsonc
{
  "api.moonshot.ai":      { "kimi-k3":            { "model": "moonshotai/kimi-k3", "pin": "pinned" } },
  "api.together.xyz":     { "moonshotai/Kimi-K3": { "model": "moonshotai/kimi-k3", "pin": "pinned" } },
  "inference.baseten.co": { "moonshotai/Kimi-K3": { "model": "moonshotai/kimi-k3", "pin": "pinned", "quant": "fp8" } },
  "api.typesafe.ai":      { "jev-1.14.0":         { "model": "typesafe/jev-1.14",  "pin": "pinned" } },
  "openrouter.ai":        { "google/gemma-4-31b-it:free": { "model": "google/gemma-4-31b-it", "pin": "pinned", "free": true } },
  "api.deepseek.com":     { "deepseek-flash":     { "model": "~deepseek/deepseek-flash-latest", "pin": "floating",
                                                    "current": "deepseek/deepseek-v4.1-flash-1017" } }
}
```

- **Host key**: the lowercase hostname of the API base URL, with no scheme, port or
  path. For per-account or per-region hosts, it's a **host family** in which one label
  is a placeholder that matches any single DNS label. Examples:
  `bedrock-mantle.{region}.api.aws`, `{account}.snowflakecomputing.com`,
  `{resource}.services.ai.azure.com`.
- **Native id**: the exact string to send as `model` to that host. (On Bedrock and
  Vertex's native APIs the id goes in the URL path instead, and Bedrock's `eu.`/`us.`
  inference profiles work only in those regions.)
- **`model`**: the model id, which is the **OpenRouter model id** (see
  [Model ids](#model-ids)).
- **`pin`**: `pinned` for a fixed model. `floating` marks a moving alias such as
  `kimi-latest` or DeepSeek's `deepseek-flash`. Floating rows appear only under
  floating `~…` model ids. `pin` is read from the id ("…-latest") or set by a
  person, so an undated name a vendor quietly repoints can still be published as
  pinned to the checkpoint it serves today.
- **`current`**: on a floating row, the checkpoint it serves today, when OpenRouter or
  models.dev names one for the same native id. It changes when the host repoints the
  alias. The site lists the row under that checkpoint too, marked "floating, today".
- **`quant`**: the quantization, when a source reports one.
- **`context`**, **`max_output`**: the host's limits for this id, in tokens, from
  the first source that states each: the host's own list, its OpenRouter
  endpoint, its models.dev entry. Absent when none does (see the model's in
  `models.json`). Hosts round differently: "1M" is 1000000 on some, 1048576 on others.
- **`operation`**: on a media id that does something other than the model's
  default (text-to-video, or image generation), what it does:
  `image-to-video`, `reference-to-video`, `enhanced-reference-to-video`,
  `transition` or `edit`. Same model, sold as its own id. See [Model ids](#model-ids).
- **`free`**: the host's free tier of the model (`…:free`, `…-free`, `free/…`):
  the same model at no charge, usually with tighter limits or prompt logging. A
  free tier is never a model id of its own, so every way to call a model is
  under that model.
- **`mode`**: the reasoning mode the id is fixed to (`pro` for a host's
  "gpt-6.2-sol-pro"). It is the same model, but it spends several times the
  reasoning tokens of the plain id, so don't route a plain request to it.
- **`main`**: on an id that is a variant of another id the host has for the same
  model, that other id. A router's `alibaba/deepseek-v4-pro` (one upstream),
  Bedrock's `eu.amazon.nova-lite-v1:0` (one region)
  and `gpt-5-2025-08-07` (a snapshot) each have a plainer id beside them
  (`deepseek-v4-pro`, `amazon.nova-lite-v1:0`, `gpt-5`), and
  that is their `main`. So does a second spelling (`anthropic/claude-opus-4-6`
  beside `claude-opus-4.6`). A reasoning switch goes the other way: models
  reason by default, so beside `claude-opus-4-5:thinking` it is the plain
  `claude-opus-4-5` that is the variant (it may run with reasoning off). The build works it out from the host's own rows: an
  id is a variant only when the plainer id is there too. A row without `main`,
  `free` or `mode` is the model's main id on that host. A model has several such
  rows when the host has no id of its own for it, only one per upstream
  (`orcarouter/…`, `vercel-ai-gateway/…`): then there is no main id.

`models.json` lists every model id: OpenRouter's whole catalog plus models only
other sources know. `source` says where an id comes from: `openrouter`,
`model-aliases.toml` (declared here), `modelsdev` (made from models.dev's
`canonical_model_id`; a few of these name a model OpenRouter lists under another
id), or `sync` (a model only a host's own list shows); several are joined by commas.

```jsonc
"moonshotai/kimi-k3": {
  "short": "kimi-k3",                          // the id without its vendor
  "name": "MoonshotAI: Kimi K3",
  "permaslug": "moonshotai/kimi-k3-20260715",  // the checkpoint behind the id right now
  "source": "openrouter",
  "output": ["text"],                          // what it returns; not every model is a chat model
  "reference_price": {                         // USD per 1M tokens; see below
    "from": "official", "host": "api.moonshot.ai", "id": "kimi-k3",
    "input": 3, "output": 15, "cache_read": 0.3, "cache_write": 3
  },
  "context": 262144,                           // tokens a request may hold
  "max_output": 65536,                         // tokens a reply may have
  "hosts": 26
}
```

`context` and `max_output` are what the maker's own API says (the row that
`official` prices), else OpenRouter's numbers for the model, else, for a model
that returns no media, what most hosts that serve it say (each host once; the
max output only from hosts that state that context; the smaller on a tie). Max output is often
a number the host picked, sometimes its whole context, but it is what requests
are capped at. Each host's own are on its rows.

`reference_price` is what to measure a discount against, in USD per 1M tokens.
`from` says which price it is, and `host` and `id` which route charges it. It is
the first of these that exists:
- `official`: the price on the maker's own API (`api.openai.com` for `openai/…`),
  as models.dev lists it: the published pay-as-you-go price at the shortest
  prompt tier, on the international US-dollar list where a maker has two;
- `openrouter`: OpenRouter's listed price for the model, which is roughly its
  cheapest endpoint;
- `cheapest`: the lowest price any models.dev provider lists or any provider
  charges on OpenRouter (counting 3 input tokens per output token). At the same
  price, a host that serves the model wins over one that `resells` (`hosts.json`).

Floating `~…` ids have none. A media model's is one route's whole price list
plus one number for one set request; see [Media prices](#media-prices).

`input` and `output` say what a model takes and returns, as media types: in,
`text`, `image`, `video`, `audio`, `file`; out, `text`, `image`, `video`, `audio`,
or for an API that returns no media, `embeddings`, `rerank` or `decisions`
(Gemini Decision 1). Those three are not called through chat completions. A
text-to-speech model is `text` → `audio`, like a music model (OpenRouter's
`speech`; no source tells the two apart reliably), and a transcription model is
`audio` → `text` (OpenRouter's `transcription`). They come from the first of
these that says:
- OpenRouter's catalog;
- what most hosts that serve the model say about their id for it, each host
  once: its own list (`architecture.input_modalities`, `modalities.input`,
  Venice's `type` and capabilities, fal's and WaveSpeed's `image-to-video` /
  `text-to-speech` category), else its models.dev entry. A host's list
  describes its endpoint, which may not pass everything through (one host's
  Kimi K3 takes no video), so this never overrides OpenRouter.

A model's `input` also counts what its hosts' `operation` ids take (an image for
`image-to-video`, what the model makes for an `edit`).

A model OpenRouter stops listing stays in `models.json` with a `delisted` date, its
rows stay published, and the syncs keep matching other hosts' ids to it, because
hosts usually keep serving it. A new OpenRouter
model shows up in `models.json` within the hour. OpenRouter's
endpoints for it, and any host whose `/models` lists it, show up in
`model-hosts.json` on the same run. `short` is the id with the vendor dropped. It is
left out when two models share a short name (validate warns about it).

Every row is a claim by one of the sources below, not a call we made: we never use
keys. `hosts.json` says which sources each host's rows come from, and lists as
`not_listed` the ids the host's own keyless list doesn't show (often dead routes,
sometimes ids a host accepts without listing, such as region suffixes or another
provider's prefix). `meta.json` has the build time and commit, and, for a build
that followed a sync, how each source did; `stats.json` has counts.

The site also publishes:
- `surplus-legacy-ids.json`: every older Surplus Intelligence id that isn't simply
  `short`, mapped to its model id (backcompat): the inverse of `surplus_legacy` in
  `models.json`;
- `hosts.json`: per host, its row count, sources, keyless list URL, the host it
  mirrors, `not_listed` ids (claimed served, missing from its own list), and
  `resells` when it routes to other providers: it sells closed-weight models
  (OpenRouter models with no Hugging Face id) from two or more labs, or
  `sync/host-config.ts` says so;
- `unmapped.json`: ids a host lists that nothing could map;
- `conflicts.json`: ids where sources disagree;
- `needs-review.json`: rows held back for a person to check;
- `host-aliases.toml`: hostnames that are the same API as another host;
- `speeds.json`: OpenRouter's recent medians per endpoint (`tps`, `latency_ms`,
  price per million tokens) for the models the last sync fetched, which are the
  busy and new ones. It changes every run, so it's published but not committed.

## Layout

```
hosts/<host>/manual.toml      people's PRs                     highest precedence
hosts/<host>/sync.toml        sync/hosts.ts: /models and served.txt
hosts/<host>/openrouter.toml  sync/openrouter.ts
hosts/<host>/modelsdev.toml   sync/modelsdev.ts (models.dev)   lowest precedence
hosts/<host>/served.txt       input to sync/hosts.ts: ids the host serves that no keyless list shows
model-aliases.toml            extra names for model ids; models OpenRouter lacks
host-aliases.toml             several hostnames, one API
state/catalog.json            OpenRouter catalog snapshot: ids, permaslugs, names, renames
state/<source>.json           what each sync could not map (feeds unmapped.json)
state/host-lists.json         every host with a keyless /models, and the URL it answers at
state/health.json             hosts whose list has stopped answering, since when
state/prices.json             what each model costs on its maker's API (models.dev), and at the cheapest
state/endpoint-prices.json    each model's cheapest OpenRouter endpoints, with their hosts
state/modalities-<source>.json what each host's list (hosts) or models.dev entry says a model takes and returns
state/limits-<source>.json    the context and max output each host's list, OpenRouter endpoint or models.dev entry states per id
state/charges-<source>.json   what each host's list (hosts) or OpenRouter (openrouter) says a media id costs
sync/host-config.ts           list URLs discovery can't guess; hosts' quirks
upstream.lock                 sha256 of the models.dev snapshot in use
```

Each sync writes only its own file, so it can never overwrite a hand edit. (The
host sync also prunes `served.txt`, an input, of ids a host's list supersedes; see
below.) For each
(host, native id), the highest-precedence source wins. The host sync doesn't map an
id that `manual.toml` or OpenRouter already maps on that host, so in practice
OpenRouter's endpoint data comes before matching on a host's list. One exception:
when a lower source names a newer checkpoint of the same model (models.dev's
`deepseek-v4-pro-0813` for a host's `deepseek-v4-pro`, which OpenRouter's permaslug
dates 0423), the newest wins, unless a person mapped the id. Hosts repoint undated
names forward and catalogs lag, and getting an older model by mistake is worse than
a newer one. Checkpoint dates come from OpenRouter's permaslugs, else from the id.
When sources disagree on the model id, the disagreement is listed in
`conflicts.json`, with `"note": "newest checkpoint"` on the chosen row when this
rule picked it.

A row looks like this:

```toml
["moonshotai/Kimi-K3"]
model = "moonshotai/kimi-k3"
pin = "pinned"   # optional in manual.toml: "~" model ids are floating, the rest pinned
quant = "fp8"    # optional
free = true      # optional: the host's free tier of the model
mode = "pro"     # optional: the id is the model fixed to this reasoning mode
```

Rows that need a person to check them are written commented out, with the reason
above them. This covers endpoints OpenRouter has disabled or hidden, moving aliases
with no `~` model, tier words, and ids several OpenRouter models claim. Endpoints only
OpenRouter can call (an OpenRouter-only hostname, base URL path or model id, or one
account's `ep-…` endpoint) are skipped. To confirm one, copy it uncommented
into `manual.toml`.


## Media prices

A media model's `reference_price` (image, video, speech, music) is one route's
price list and what one set request costs under it:

```jsonc
"reference_price": {
  "from": "openrouter", "host": "openrouter.ai", "id": "some/video-model",
  "usd": 0.1, "per": "second", "at": { "resolution": "720p", "duration": 5 },
  "charges": [
    { "unit": "output_second", "usd": 0.1, "when": { "resolution": "720p" } },
    { "unit": "output_second", "usd": 0.2, "when": { "resolution": "1080p" } },
    { "unit": "request", "usd": 0.3, "minimum": true }
  ]
}
```

`usd` per `per` is the set request, the number to sort and compare by:
- image: one 1K (1024x1024) image, medium quality where quality changes the price;
- video: per second of a 5 s clip at 720p with audio, or the nearest length and
  resolution offered;
- speech: per 1,000 characters;
- music: per minute, or per request when that's all a source says.

`at` is the request priced, when the charges depend on it; `estimated` is set
when the number rests on an estimate (how long 1,000 characters take to say).
`from` is the first source that can price that request: `openrouter` (its image
and video listings and catalog prices), `vercel` (Vercel's AI Gateway list),
`venice` (Venice's list; its video by quote). It is always the model's default
operation, never an `operation` id. A source that bills by the token counts only
where the maker publishes the tokens a request makes (gpt-image, Gemini,
Seedance); else the model has no reference price.

A charge is `{ unit, usd, when?, included?, minimum? }`, in USD:

- **`unit`**: `output_image`, `input_image`, `output_megapixel`, `input_megapixel`,
  `output_second`, `input_second`, `input_character`, `input_token`,
  `output_token`, `input_image_token`, `output_image_token`,
  `output_video_token` or `request`. Characters and tokens are per 1M, like
  text prices; the rest are per one. Plain tokens are text: hosts bill an
  image's or a video's tokens apart, often at another rate.
- **`when`**: the request params the charge depends on, with the host's own
  values: `resolution`, `quality`, `size`, `style`, `scale`, `mode` (a host's
  named tier: `reference`, `moodboards`, `long`), `audio`, `video_input`,
  `voice_control`, `duration` (a job of that many seconds), `duration_over`
  (past that many seconds), `max_pixels`, `min_pixels`. A charge without it is
  the flat one.
- **`included`**: the first that many are free (an edit's first input image).
- **`minimum`**: a lower bound, not a price to add: on `request`, the whole
  request costs at least that (OpenRouter's minimum per video); elsewhere the
  lowest the unit costs.

A request pays, for each unit it uses, the charge whose `when` it matches with
the most params. Venice prices video only by quote, per request, and the quote
isn't always linear in length, so its video charges are whole jobs at the
length nearest 5 s, for each resolution (and with and without audio where
that's a choice). Each Venice video id is quoted when it's new and then once a
day (`VENICE_QUOTES=all` requotes all). The host lists are read every hour,
OpenRouter's video list every hour and each image model's endpoints when the
model is new and then once a day. When its endpoints disagree, openrouter.ai
gets the price of the endpoint OpenRouter lists first.

## Model ids

A model id is an **OpenRouter model id**, exactly as OpenRouter writes it:
`moonshotai/kimi-k3`, `minimax/MiniMax-M2.7`. OpenRouter's floating `~…-latest`
routers, such as `~typesafe/jev-latest`, are model ids too. When OpenRouter tracks a
checkpoint separately, it gets its own id: `deepseek/deepseek-v4-pro-0813`.

A model id names a model, never an operation. A host id for a media operation
other than the model's default maps to the model, on a row with `operation`
(OpenRouter does the same: one id, the operation a request param).
Text-to-video and image generation are the default; `image-to-video`,
`reference-to-video`, `enhanced-reference-to-video`, `transition` and `edit`
are operations. The operation comes from the id
("seedance-2-0-image-to-video", "veo3.1/image-to-video", "gpt-image-2/edit"; a
"video-to-video" id is the model's `edit`) or,
on Venice and uncensored.com, from the list ("seedance-2.0" is "Seedance 2.0
I2V"). A model that does only one operation is the model itself: name the host's
id in `model-aliases.toml`.

A free tier isn't its own model either: it is the model, on a row marked `free`. Service
tiers (`:batch`, `:flex`, `:priority`) and a host's web-search offers (`:web`)
are not mapped. A reasoning mode is not a variant: models reason by
default, so "claude-opus-4-5:thinking" is `anthropic/claude-opus-4.5`, and an id
with reasoning switched off ("glm-5.1-non-thinking", "grok-4.20-0309-non-reasoning")
is not the model and stays unmapped.

A reasoning mode OpenRouter lists as a model is not a model either. From GPT-5.6
on, OpenAI has no "pro" model to call: you send `reasoning.mode: "pro"` to the
model itself. OpenRouter still lists `openai/gpt-6.2-sol-pro`, and says it "is the
same underlying model as GPT-6.2 Sol". Such an id is a name of that model
(`aliases` in `models.json`), and a host's "gpt-6.2-sol-pro" maps to
`openai/gpt-6.2-sol` on a row marked `mode = "pro"`. `openai/gpt-5.5-pro` and
earlier are models of their own.

Rows are keyed by the id, not the permaslug. Permaslugs change whenever OpenRouter
swaps the checkpoint behind an id, so keying by them would rewrite every row with
no routing change. `models.json` publishes each id's current permaslug instead.

Each model id also resolves from these names, case-insensitively:
- its short name (`kimi-k3`), when only one model has it;
- its permaslug;
- any id OpenRouter renamed it from (detected automatically);
- any OpenRouter id that is it in a reasoning mode (`openai/gpt-6.2-sol-pro`);
- names listed in `model-aliases.toml`.

`model-aliases.toml` holds only:
- `surplus_legacy`: every older Surplus Intelligence catalog id that is this model
  or any of its operations, other than the short name (`kling-o3-4k-image-to-video`
  on `kwaivgi/kling-o3-4k`). The catalog sometimes has one id per
  seller for the same offer (`uncensored-seedance-2-0-t2v`); the model lists each;
- other `aliases`, names more than one host uses. One host's own spelling
  (fal's `fal-ai/kling-video/o3/pro`) is its `aliases` in `sync/host-config.ts`;
- ids for models OpenRouter doesn't list, in the same `vendor/slug` shape.

Models only models.dev knows use its `canonical_model_id`, which mostly follows
OpenRouter's naming but not always (`mistralai/mistral-medium-2604` is OpenRouter's
`mistral-medium-3-5`). Merge such pairs with an alias in `model-aliases.toml`.

## Sources

1. **models.dev** ([api.json](https://models.dev/api.json), MIT).
   - Any provider with an HTTP base URL becomes a host.
   - The model key is the native id.
   - The model id comes from `canonical_model_id`.
2. **OpenRouter public data**, unauthenticated, at about one request per second.
   - **Fetched**: every hour for models with roughly $100/month or more of traffic
     and models OpenRouter added in the last 30 days; once a day for every other
     model. A full pass (`OPENROUTER_ALL=1`) takes about 10 minutes at 1 request
     per second.
   - **What it gives**: the provider's model id (`provider_model_id`) and the base
     URL OpenRouter calls.
   - **Hosts**: providers OpenRouter calls through an SDK get their HTTP host
     (Bedrock → `bedrock-runtime.{region}.amazonaws.com`, Vertex →
     `aiplatform.googleapis.com`). OpenRouter's own Azure or Alibaba resource becomes
     the family every customer's resource belongs to
     (`{resource}.services.ai.azure.com`). Hostnames made only for OpenRouter
     (`openrouter.*`) are skipped: nobody else can call them.
3. **Per-host syncs** for every host with a public, keyless `GET /models`. Each
   hour the sync probes `<base>/models` for every base URL models.dev and OpenRouter
   report (about 400 URLs, about 25 seconds). Any host that answers is synced, with no
   file to add, and `state/host-lists.json` records it, so a new host shows up in
   the commit. The sync also maps the ids in each host's `served.txt`, which covers
   hosts whose list needs a key; it was seeded from a marketplace's live routing.
   A host with a keyless list needs no `served.txt`, except for ids its list has
   that `include` in host-config filters out; the sync deletes every other id from
   it (listed already, or a dead route) and the file once it is empty. A list host
   whose list has failed for 14 days loses its rows and its `served.txt`. A host
   with only a `served.txt` is dropped the same way once its hostname has not
   resolved for 14 days.

   A host can accept ids its list leaves out. AILE lists only `<provider>/<model>`
   ids, and documents `auto/<bare id>` for "any provider that lists the id", so
   each of its chat models also gets an `auto/…` row (`also` in host-config),
   which is its main id there.

   A list of several pages is followed with `next` in host-config: fal's
   gallery API (100 entries a page behind a cursor) and WaveSpeed's website,
   whose JSON list is the same 1,200 models the API's keyless `/models` refuses
   to show. Neither host is in models.dev or OpenRouter's provider list, so
   discovery never found them.

   A host declared in `sync/host-config.ts` as a `mirror` of another (agent-zero,
   mordiem and mor.org resell Venice under Venice's ids) maps every id the upstream
   also has the way the upstream does, including its `manual.toml` rows.

   Otherwise a native id is mapped using the first of these that applies:
   - an exact name (model id, permaslug, alias), also after a router's prefix
     (`vercel-ai-gateway/sakana/fugu-max`: the last two segments, when the first
     is a vendor the registry knows or the two are an exact model id; not
     `lyria-3-pro/music`, whose last word is another model's short name) and for
     OpenRouter's floating ids (`jev-latest` is `~typesafe/jev-latest`);
   - an exact match on a Hugging Face id, or the same id OpenRouter or a person
     mapped on another host. Not when that host resolved an undated name to a
     dated checkpoint (`deepseek-r1` → `deepseek-r1-0528`): another host may
     resolve it differently;
   - a normalized match, ignoring routing decorations (`@region`, `-maas`,
     `-v1:0`) and the operation a media host sells separately (`-text-to-video`,
     `-i2v`). In a deeper id the last two segments count as one name too
     (`veo3.1/fast` is `veo-3.1-fast`, `flux-2-max/edit` is `flux-2-max-edit`,
     `wan/v2.7` is `wan-2.7`); the last segment alone has to carry a digit there,
     since it is often what the endpoint does (`video-upscale`, `music`). A
     dotted version's `v` doesn't count (`grok-imagine-image-v2.0` is
     `grok-imagine-image-2.0`), but a lone `v1` does (`rerank-v1` is not
     `rerank-1`);
   - `<model>/edit`, `<model>/transition` and `<model>/text-to-image` name the
     model in front of them, when that model is known to return what the
     endpoint makes (so a host's `text-to-image` of a video model is not the
     video model).

   A normalized match must also agree with what the list says the entry returns,
   when it says image, video or audio: fal's `kling-video/o3/pro` is a video
   endpoint, not OpenRouter's o3-pro. A list that says `text` says nothing
   (OpenAI-compatible lists call embeddings and speech `text` too).

   These are never mapped automatically, from any source (an OpenRouter row that
   would do it is held for review; models.dev and host-list ids stay unmapped):
   - ids with a tier or variant word the model id lacks: `-fast`, `-flex`,
     `-lightning`, `e2ee-`, `:web`, `-non-thinking`, and fine-tunes such as `-abliterated`,
     `-uncensored`, `-distill` (also checked against a host's display name where
     configured, so Venice's "Qwen 3.6 Plus Uncensored" is not Qwen 3.6 Plus);
   - moving aliases that have no `~` model to sit under.

   An OpenRouter endpoint whose id is another model's own name is held for review
   too: Azure's "gpt-6-luna" under GPT-6 Luna Decisions, which is OpenRouter's
   product on another API of that model.

   Anything unmapped goes to `unmapped.json`; nothing is guessed.
4. **Manual**: pull requests.

If a source fails or changes shape, its previous rows are kept and the hourly job
fails visibly after publishing; if OpenRouter's catalog is unavailable, the other syncs use the last
snapshot. Rows are removed when a source answers normally and no longer lists
them, and otherwise only after a set time:
- a host whose list has failed, or whose hostname has not resolved, for 14 days;
- OpenRouter rows of a model OpenRouter delisted, or has listed with no endpoints,
  for 30 days (nothing refreshes them; hosts' own lists and models.dev still carry
  routes that stay live).

## Contributing

**Add or fix a mapping.** Edit or create `hosts/<host>/manual.toml`. Don't edit
the other files in `hosts/`; the syncs rewrite them every hour.

**Add a host that has a public `/models` endpoint.** Usually there's nothing to
do: any host models.dev or OpenRouter knows is found within the hour. Add an entry
to `sync/host-config.ts` only in these cases:
- the list isn't at `<base>/models`;
- neither upstream knows the host;
- its list needs hints or filtering, is paginated (`next`), or says what each
  entry does in some other way than `architecture` / `modalities` (see
  `lib/hostsync.ts`).

```ts
'api.example.com': { models: 'https://api.example.com/api/v1/models' },
```

`node sync/hosts.ts api.example.com` syncs one host.

**A host has no keyless `/models`.** Add the ids it serves to
`hosts/<host>/served.txt`, one per line, sorted, and remove them when the host
retires them (check its deprecation page: the sync only notices once the host
gets a keyless list or its hostname stops resolving). The hourly
sync maps them like listed ids. Add a `manual.toml` row only for an id the sync
maps wrongly or can't map; `unmapped.json` lists those. Give the row a comment
with the evidence.

**Two hostnames for one API.** Add a line to `host-aliases.toml`.

**Import an existing mapping table.** Use `node scripts/import-mappings.ts
export.json [--decisions decisions.json] [--write]`. The format is documented in
the script.
- Native ids go into `served.txt` for hosts without a keyless list; for a host with
  one, only ids its list has but `include` filters out.
- It writes no mappings. It runs the sync's own matching and prints every pair the
  sync would map differently or not at all; settle each with an alias in
  `model-aliases.toml`, a commented `manual.toml` row, or nothing.
- `decisions.json` records a person's answers to an earlier run.
- Ids that OpenRouter doesn't list are declared in `model-aliases.toml`.

Every pull request runs `validate.ts`, which checks:
- every TOML file parses and has no duplicate keys;
- host keys are normalized;
- every `model` is a well-formed model id, and `pin` agrees with it;
- machine-written files are byte-for-byte what the formatter produces;
- no synced row disappears unless its own sync dropped it.

It also reports hand-maintained content that has gone stale: a `manual.toml` row
the host no longer lists, a `host-config.ts` or `host-aliases.toml` entry for a
host that is gone, a short name two models share. These don't block a pull
request or the hourly commit; `validate.ts --strict` fails on them.

## Run locally

Node 22.18+ runs the `.ts` files directly, with no build step (CI uses Node 26).

```sh
pnpm install
pnpm sync           # all sources (OpenRouter's hourly selection takes a few minutes at 1 req/s)
pnpm sync:hosts     # or one source; `node sync/hosts.ts api.deepinfra.com` for one host
pnpm build          # -> dist/
pnpm validate
pnpm test && pnpm typecheck
```

For debugging: `VERBOSE=1` logs every non-exact match, `OR_LIMIT=<n>` fetches only
the first n OpenRouter models, `OPENROUTER_ALL=1` fetches all of them, and
`SYNC_CACHE=0` turns off the 30-minute cache of upstream responses in `.cache/`.

`scripts/seed-aliases.ts <ids-url>` proposes `surplus_legacy` entries by diffing a
list of model ids against the OpenRouter catalog. It is a one-off tool, not part
of the sync.

## Automation

`.github/workflows/sync.yml` runs every hour:
1. sync
2. build
3. validate (errors stop the run here)
4. commit to `main`
5. publish `dist/` to GitHub Pages
6. fail if a source failed or something hand-maintained is stale
   (`validate.ts --strict`), so the run ends red with the data already published.

The commit message summarises the rows added, removed and changed per host. A push
to `main`, such as a merged PR, rebuilds and republishes. `main` must allow pushes
from `github-actions[bot]`.

## Notes

Not affiliated with OpenRouter or models.dev. OpenRouter's `stats/endpoint` and
`rankings` routes are undocumented and may change; this repo only reads them,
without a key, slowly. Some upstream ids and base URLs only work through
OpenRouter's own accounts; those endpoints are skipped.
