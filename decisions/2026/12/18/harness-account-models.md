# A dev3 harness account is exactly its own credentials, and its ChatGPT lists come from the backend

> "No email for the OpenAI ChatGPT sign-in" is superseded by `decisions/2026/12/26/chatgpt-sign-in-named-by-id-token.md`: dev3 reads the `id_token` pi drops.

Superseded in part on 2026-12-22 by `decisions/2026/12/22/chatgpt-astra-token-window.md`: GPT-6.3 Astra no longer takes the window the ChatGPT list suggests; it runs 600k, or the list's `max_context_window` when that is lower.

Superseded in part on 2026-12-22 by `decisions/2026/12/22/dev3-agent-opus-5-6-default.md`: Claude Opus 5.6 leads only an account whose default was already a Claude model, and a chat begun before it keeps its model.

## Context

The first real run of the dev3 harness on a ChatGPT sign-in offered Gemini and API-key GPT models and preselected
Gemini 4 Argon. GPT-6.3 Astra was missing. Two causes. First, the worker inherited the user's shell env, so pi counted
`google` and `openai` as configured through `GEMINI_API_KEY` / `OPENAI_API_KEY`; the newest-first sort then put the
Gemini family first. Second, pi's catalog is the pi-ai data it shipped with: the pi.dev overlay is off (`PI_OFFLINE`,
`privacy.ts`), and pi 1.7.0 and 1.8.0 both lack gpt-6.3-astra.

Updated 2026-12-20: an account signed in through pi's "OpenAI (ChatGPT subscription)" sign-in is provider `openai` with
an OAuth credential, not `openai-codex`, so it got pi's whole `openai` catalog (Healthcare variants, no GPT-6.3 Astra),
and its account line said only its label.

## Decision

- **Env.** `harnessWorkerEnv` (`account-worker.ts`) drops every shell credential (`withoutUserCredentials`) on every
  board, not only on a scoped QA board. A turn's own commands still get them back through `harnessToolEnv` →
  `workerData.toolEnv` → the turn's `taskEnv`, so `gh` and `aws` in the agent's shell work as they do in a terminal.
  The user's `PI_*` settings are never handed back. This supersedes "Provider keys from the shell" in
  `decisions/2026/12/09/own-harness-design.md`.
- **Listing.** `signedInModels` (`account-dir.ts`) keeps only providers whose credential pi found in the account itself
  (`getProviderAuthStatus` source `stored`, `runtime`, `models_json_key` or `models_json_command`). It drops
  `environment` (an env key; Vertex ADC and Bedrock profiles report this too, since they hang on env variables) and
  `fallback`, which in pi 1.7.0 is an `apiKey` an extension registered for a provider (`provider-composer.js`), not
  the account's own credential.
- **Default model.** A turn whose task names no model runs the head of `dev3ModelOrder` (`agent-live-models.ts`):
  the account's startup model, else the newest. It is the list the Launch dialog preselects from, so the two agree;
  pi's own per-provider default (`defaultModelPerProvider`) can be an older model. A list that cannot be read leaves
  the choice to pi.
- **ChatGPT lists.** `chatgpt-catalog.ts` asks the backend each ChatGPT sign-in already talks to, with the account's
  own token, for the models it may use (`CHATGPT_CATALOG_SOURCES`):
  - `openai-codex`: `GET <baseUrl>/codex/models?client_version=…` with `chatgpt-account-id`, the request the Codex
    CLI makes (codex-rs `codex-api/src/endpoint/models.rs`);
  - `openai` with an **OAuth** credential (pi's "Sign in with ChatGPT", `auth/oauth/openai-chatgpt.js`):
    `GET <baseUrl>/models` with the token alone. The OpenAI API answers that token in the Codex shape
    (`{ models: [{ slug, visibility, context_window, input_modalities, … }] }`), not its usual `{ data }`. An `openai`
    **API key** keeps pi's list untouched: no request, no floor.

  Only `visibility: "list"` models are kept, in the backend's order, and they replace the provider's models through
  `registerProvider`. A model pi does not know copies the newest built-in of its tier; the backend's window wins.
  `input_modalities` never take image away from a model pi knows: such a model only gains image when the backend lists
  it (`inputFor`). Only a model copied from a sibling takes the backend's word alone, and an empty list counts as
  missing, so a malformed answer cannot turn an account text-only. On a failure, `CHATGPT_FLOOR_MODELS` adds what dev3
  knows pi lacks. The worker caches each provider's list for an hour, and waits 5 minutes after a failure before asking
  that provider again. The sources are asked in parallel, and turns reuse the cache and fetch only when there is none.
- **Audio.** The raw `input_modalities` stay in the cache (`ChatgptModel.inputModalities`), but no audio flag is derived
  from them. Both sources are subscription credentials, and on the ChatGPT-subscription route `/v1/responses` refuses
  an `input_audio` part with 400 `subscription_sharing_unsupported_capability` ("supports text, image, and file input"),
  even for a model that lists audio (spike <seq:2970>). A microphone must gate on a credential that may send audio.
- **Which sign-in an account is.** The two ChatGPT sign-ins and an OpenAI key all read "ChatGPT" or "OpenAI" otherwise.
  Every place an account shows (Launch dialog chip and its rows, the conversation account line, the settings chip's
  Account row, Settings → Accounts) names the kind beside the label: `harnessSignInName` (`shared/harness-accounts.ts`)
  gives "ChatGPT (OpenAI)", "ChatGPT (Codex)" or the provider name, plus "API key" for a key, and the sign-in button
  uses the same words, and the sign-in dialog gives the two ChatGPT buttons a dev3 line naming their route (Codex backend,
  OpenAI API), since pi's lines name the same plan. `HarnessAccountName` renders label, kind and email in one line, with
  one separator: a single kind that starts with the label stands in for it ("ChatGPT" reads "ChatGPT (OpenAI)"), and
  any other label stays as typed with the kind beside it.
- **No email for the OpenAI ChatGPT sign-in.** Its access token carries no email or profile claim, and pi stores no
  `id_token`. pi's code exchange does get one (it checks it is there, then drops it), and a refresh response is not
  required to carry one. Reading it would mean intercepting pi's token exchange inside the sign-in and keeping the
  email in a dev3 file of its own, since pi's refresh rewrites the stored credential whole. Not done: only the kind ships.

## Risks

- `client_version` is a constant (`CODEX_MODELS_CLIENT_VERSION`). A future model whose minimum client version is
  higher stays hidden until dev3 raises it, so keep it in step with `agent-model-cli-requirements.ts`.
- Neither endpoint is a documented contract for these tokens. If a shape changes, parsing throws and the floor applies.
- An account whose env (account settings) sets a provider key no longer lists that provider: an env key is not a
  credential the account holds. Signing in or a models.json key is the way.

## Alternatives considered

- **Allow pi's pi.dev overlay.** Rejected: it adds an egress destination dev3 would choose.
- **Upgrade pi.** Rejected: 1.8.0 ships no gpt-6.3-astra either.
- **A dev3-shipped overlay only.** Kept as the floor, because it is only as fresh as a dev3 release.
