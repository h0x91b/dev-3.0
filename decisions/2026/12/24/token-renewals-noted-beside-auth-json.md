# Token renewals are noted beside auth.json, as hashes

## Context
Two chats can hold the same dead access token. The first renews it; the second then finds another token in `auth.json` and must tell a renewal from a different sign-in. Only a ChatGPT token names its account. For the rest dev3 kept old → new pairs in the worker's memory, so a chat in another worker, or in another dev3 process, stopped with `account-changed`.

## Investigation
The `two-workers` case of the `provider-auth` contract scenario holds two real workers on one opaque token until both are rejected. Without the shared note both turns end `account-changed`; with it both settle on one renewal.

## Decision
`src/bun/harness/renewal-lineage.ts` keeps the last 50 pairs in `dev3-token-renewals.json` in the account's folder: SHA-256 of the old and of the new access token, never a token. A worker also keeps its own pairs in memory, so a folder that takes no file costs only the sharing: the chats of the worker that renewed go on as before.

`renewSignIn` writes the pair inside the OAuth flow's own `refresh`, which pi calls under its `auth.json` lock before it stores the new token. So a reader that sees the new token always finds its pair: nothing waits or polls, and the lock also orders the writers.

## Risks
- It relies on pi calling `oauth.refresh` inside `credentials.modify`. A unit test and the contract case fail if the order changes.
- A renewal made by another program (terminal pi) or by pi's own near-expiry path is not noted and still reads as a changed sign-in.
- An agent that can write the account folder could forge a pair. It could already replace `auth.json` itself.
- If the file is missing, damaged or cannot be written, the renewal still counts and chats in other workers fall back to Retry, as before this change. Older dev3 versions and pi open the folder's files by name and never see this one; removing an account removes it with the folder.

## Alternatives considered
- **The host broadcasts renewals to its workers**: a worker can see the new token before the message arrives, and a second dev3 process never gets it.
- **Write the pair after the renewal returns**: leaves a window in which a reader sees the token without its pair.
- **Trust any newer token in the same account folder**: the user may have signed in as someone else, and the message would go out on that account.
