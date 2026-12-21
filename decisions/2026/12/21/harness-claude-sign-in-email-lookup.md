# Look up a Claude sign-in's email from Anthropic's profile endpoint

## Context
A dev3 harness account names its sign-in's email so two accounts of one provider can be told apart. A ChatGPT token is a JWT carrying the email; a Claude subscription token (`sk-ant-oat...`) is opaque, so two Claude accounts both read "Claude" with nothing else.

## Investigation
`GET https://api.anthropic.com/api/oauth/profile` with the sign-in's own access token as a Bearer returns `account.email` (Claude Code reads the same endpoint). It is not publicly documented. pi rewrites `auth.json` on every token refresh, so a field dev3 added to the credential there would be lost.

## Decision
`src/bun/harness/account-profile.ts` looks the email up and keeps it in dev3's own `dev3-profile.json` in the account dir; `readHarnessSignIns` adds it to a sign-in that carries none. `lookUpMissingHarnessEmails` (`src/bun/rpc-handlers/harness-accounts.ts`) runs in the background when Settings or the composer lists accounts, tries each sign-in once per run, and pushes `harnessAccountsChanged` when an email lands. A new sign-in on an account forgets its stored emails first.

## Risks
The endpoint may change or vanish; the lookup then fails, logs a warning, and the row shows no email as before. The request goes only to the provider the user signed in to, with that provider's own token: no dev3 egress.

## Alternatives considered
Writing the email into `auth.json` (lost on refresh). Asking the user to name each account (rename already exists, but nobody should have to). Decoding the token (opaque).
