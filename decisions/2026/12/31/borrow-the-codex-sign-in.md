# The first job may run on Codex's own ChatGPT sign-in

## Context

A newcomer who already uses Codex had to sign in to ChatGPT once more before the first job. Codex keeps its sign-in in
`$CODEX_HOME/auth.json` (default `~/.codex`), shared by the CLI, the IDE extension and the desktop app. Its refresh
token works once: a second program that uses it signs the person out of Codex
(`decisions/2026/10/16/claude-subscription-in-third-party-harnesses.md`, "One owner per grant").

How long the access token lives is not documented. Codex renews it 5 minutes before the token's own `exp`; its 8 days is
a fallback for a token without one. Nothing in the request ties the token to an installation: it is a plain bearer with
the account id, and pi's `openai-codex` provider uses the same OAuth client id. pi's newer `openai` sign-in asks for
another scope, so the borrowed token serves `openai-codex` only.

## Decision

On an explicit click dev3 uses that access token until it ends, then asks for a sign-in of its own. The product owner
decided it, knowing that OpenAI may refuse such use: a refusal leads to the same sign-in.

- **Nothing is copied.** The account dir holds `dev3-borrowed.json`: where Codex's home is and a hash of the person and
  workspace. The token is read from Codex's file for each request (`src/bun/harness/borrowed-codex.ts`), so a token
  Codex has renewed is picked up by itself. Another person's sign-in in Codex is never used in its place.
- **No renewal is possible.** The worker's credential store hands pi a credential with an empty refresh token, and its
  `modify` never runs the renewal: it reads the file again. Only a store without the borrowed sign-in can write.
- **Offered** on the first screen when the token has at least an hour left (`exp` minus now) and dev3 has no account.
  Not for an API key, a token without `exp`, a sign-in Codex keeps in the system's keychain or in memory, or a
  government workspace. Reading the date is local; nothing is sent before the click.
- **The end.** Under 15 minutes the first screen and the message box say so before work is given. Under 5 minutes nothing
  is sent. A 401 ends it whatever the date says: the token's hash goes to `dev3-borrowed-refused.json`.
- **After it.** The sign-in dev3 offers is `openai-codex` on the same account, so the chat keeps its model and account. The
  message is then sent again; a turn cut off in the middle is told to go on.
- **Works with it:** limits, image generation, subagents and account Auto. Auto passes over it once it has ended.

ChatGPT only. A Claude Code subscription in another program is a separate risk nobody asked for.

## Alternatives

- **Copying `auth.json`**, as "import" of a terminal account does: two owners of one refresh token.
- **Storing the access token** in the account: a copy to protect, and it would go stale when Codex renews.
- **Running the first job in the Codex terminal**: it is still offered as a link, but it is another agent.
