# Renewing a sign-in the provider rejects, and saying why it did not answer

## Context
A ChatGPT (Codex) account failed every message with "Your authentication token has expired", days before the expiry stored for it. The card said "The service denied access / Some steps may have run", the history said something else, and there was no Retry.

## Investigation
- pi 1.7.0 refreshes an OAuth token only when the stored `expires` is under five minutes away (`pi-ai/dist/auth/resolve.js`). A 401 never starts a refresh, so a token revoked early is sent again on every request.
- pi reads a WebSocket 401 as a transport failure: it repeats the request over SSE with the same token and keeps that session on SSE until the worker ends.
- The model list used the same dead token and then waited out its retry window, even after a new sign-in.
- dev3 told failures apart by a pattern over the error text, so 401 and 403 read the same, and pi words every Codex 429 as a usage limit. pi also puts the whole answer of the sign-in service into its error.
- A message delivered through the inbox, or with a picture pi made smaller, always went to review, which claims that steps may have run.

Why the reported token was rejected is not known: the logs hold no refresh and no stored expiry.

## Decision
`src/bun/harness/provider-auth.ts` wraps the worker's `runtime.streamSimple`.

- A 401 on an OAuth sign-in before any output renews it once and sends the request once more. The renewal runs under pi's own `auth.json` lock and only while the rejected token is still the stored one, so concurrent turns, workers and processes share it. If another process already stored a newer token, that one is used.
- Never on another identity: the new token must come from this renewal or name the same ChatGPT account and user. An API key is never renewed or fallen back to.
- A refresh token the service refused is not offered again. After any part of a reply arrived, nothing is repeated.
- The model lists (`chatgpt-catalog.ts`, `anthropic-catalog.ts`) use the same renewal, and ask again as soon as the stored token changes.
- The reason is stored as `HarnessProviderFailure` (`src/shared/harness-provider-failure.ts`): a kind, status, phase, transport and retry time, each checked against a fixed list. The push, the ledger, the transcript, the board and "Copy details" all read that one record.
- `recovery.ts` offers a manual Retry when the provider refused before any reply, however the message was sent. Automatic retry keeps its old conditions.

## Risks
- The wrapper relies on pi internals: `runtime.streamSimple`, the runtime's credential store, and the reset of the WebSocket fallback. The `provider-auth` contract scenario fails if one of them changes.
- For providers other than ChatGPT a token names no account dev3 can compare, so a token another process renewed counts as a changed sign-in and the user presses Retry.
  *Superseded on 2026-12-24 for renewals dev3 makes: they are noted for every worker and process (`decisions/2026/12/24/token-renewals-noted-beside-auth-json.md`). It still holds for a token another program renewed.*
- A real WebSocket 429 or 403 still leaves the session on SSE, as in pi.

## Alternatives considered
- **Patch pi**: the right place in the long run, but dev3 would carry the patch across every pi update.
- **Override the credential store** to report an early expiry: pi would refresh on the next request, but the failed one stays failed, and the store cannot see which token was rejected.
- **Restart the turn from the host**: it would repeat tools that already ran.
- **Only improve the message**: the user would still sign in by hand although the refresh token may work.
