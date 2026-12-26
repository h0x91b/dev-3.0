# "Sign in with ChatGPT" is named by the `id_token` that pi drops

## Context

A dev3 Agent account signed in under the provider `openai` read "no email or team known", so two accounts could not be told apart where the choice decides who pays.

## Investigation

- **The access token names nobody.** Its claims are `sub`, `client_id`, `scope` and an encrypted block. The `openai-codex` token carries the email and the plan.
- **OpenAI's userinfo endpoint does not help.** One live request with a real token, whose scopes include `openid profile email`, answered 200 with `sub` alone, the token's own.
- **pi drops the `id_token`.** Its sign-in asks for the same scopes, requires an `id_token` in the answer and discards it. A renewal goes to the same endpoint; OpenID Connect lets it carry one too.

## Decision

- The account's worker reads the `id_token` of every answer from OpenAI's token endpoint (`watchIdTokens` in `profile-store.ts`) by wrapping its own thread's `fetch`: pi's module offers no hook. dev3 asks for nothing itself.
- The email, and the plan where a claim names it, go to `dev3-profile.json` with a hash of the subject. They show only while the stored token has that subject, so one person's name never lands on another's sign-in.
- An account signed in before this says "sign in again to show the email". A renewal that names the owner clears it. After a sign-in that named nobody the hint is gone too: another one would not help.

## Risks

- No real `id_token` was seen: whether it carries the email, or a renewal carries one at all, shows only on a real sign-in. If not, the account reads "no email or team known" as before.
- If pi moves the token endpoint, the name stops being kept. The worker test on pi's own code fails then only if its fake moves too.

## Alternatives considered

- **Patching pi:** a patch to carry through every update for one line.
- **Matching a terminal Codex login:** the token holds no account id in the clear, so only a guess could join them.
