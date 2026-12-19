# A dev3 harness account is exactly its own credentials, and its ChatGPT list comes from the backend

## Context

The first real run of the dev3 harness on a ChatGPT sign-in offered Gemini and API-key GPT models and preselected
Gemini 4 Argon. GPT-6.3 Astra was missing. Two causes. First, the worker inherited the user's shell env, so pi counted
`google` and `openai` as configured through `GEMINI_API_KEY` / `OPENAI_API_KEY`; the newest-first sort then put the
Gemini family first. Second, pi's catalog is the pi-ai data it shipped with: the pi.dev overlay is off (`PI_OFFLINE`,
`privacy.ts`), and pi 1.7.0 and 1.8.0 both lack gpt-6.3-astra.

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
- **ChatGPT list.** `codex-catalog.ts` asks `GET <baseUrl>/codex/models?client_version=…` with the account's own token
  and `chatgpt-account-id`. This is the request the Codex CLI makes (codex-rs `codex-api/src/endpoint/models.rs`), and
  it goes to the same host as the turns. Only `visibility: "list"` models are kept, in the backend's order, and they
  replace `openai-codex`'s models through `registerProvider`. A model pi does not know copies the newest built-in of
  its tier. On a failure, `CODEX_FLOOR_MODELS` adds what dev3 knows pi lacks. The worker caches the list for an hour,
  and waits 5 minutes after a failure before asking again. Turns reuse the cache and fetch only when there is none.

## Risks

- `client_version` is a constant (`CODEX_MODELS_CLIENT_VERSION`). A future model whose minimum client version is
  higher stays hidden until dev3 raises it, so keep it in step with `agent-model-cli-requirements.ts`.
- The endpoint is the ChatGPT backend's, not a public API. If its shape changes, parsing throws and the floor applies.
- An account whose env (account settings) sets a provider key no longer lists that provider: an env key is not a
  credential the account holds. Signing in or a models.json key is the way.

## Alternatives considered

- **Allow pi's pi.dev overlay.** Rejected: it adds an egress destination dev3 would choose.
- **Upgrade pi.** Rejected: 1.8.0 ships no gpt-6.3-astra either.
- **A dev3-shipped overlay only.** Kept as the floor, because it is only as fresh as a dev3 release.
