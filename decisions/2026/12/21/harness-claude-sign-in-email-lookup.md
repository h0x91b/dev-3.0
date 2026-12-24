# Look up a Claude sign-in's email from Anthropic's profile endpoint

> Extended by `decisions/2026/12/24/name-accounts-by-their-sign-in.md`: the same answer's organization is kept too, and an account with a stored email is asked about once more.

## Context
A dev3 harness account names its sign-in's email so two accounts of one provider can be told apart. A ChatGPT token is a JWT carrying the email; a Claude subscription token (`sk-ant-oat...`) is opaque, so two Claude accounts both read "Claude" with nothing else.

## Investigation
`GET https://api.anthropic.com/api/oauth/profile` with the sign-in's own access token as a Bearer returns `account.email` (Claude Code reads the same endpoint). It is not publicly documented. pi rewrites `auth.json` on every token refresh, so a field dev3 added to the credential there would be lost.

## Decision
`src/bun/harness/account-profile.ts` looks the email up and keeps it in dev3's own `dev3-profile.json` in the account dir; `readHarnessSignIns` adds it to a sign-in that carries none. `lookUpMissingHarnessEmails` (`src/bun/rpc-handlers/harness-accounts.ts`) runs in the background when Settings or the composer lists accounts, skips a token whose `expires` has passed without spending its attempt, tries each access token once per run (keyed on a hash of the token, so pi's refresh of an expired token earns a new attempt; dev3 never refreshes a token itself, since refresh tokens rotate and only pi holds `auth.json.lock`), and pushes `harnessAccountsChanged` when an email lands. A new sign-in on an account forgets its stored emails first, and a lookup stores its email only if `auth.json` still holds the token it asked with, so a lookup that ends after a sign-in change cannot bring back the previous person's email.

## Risks
The endpoint may change or vanish; the lookup then fails, logs a warning, and the row shows no email as before. The request goes only to the provider the user signed in to, with that provider's own token: no dev3 egress.

## Alternatives considered
Writing the email into `auth.json` (lost on refresh). Asking the user to name each account (rename already exists, but nobody should have to). Decoding the token (opaque).
