# "Sign in with ChatGPT" reads limits by email while one workspace is known for it

## Context

A dev3 Agent chat signed in through "Sign in with ChatGPT" (provider `openai`) showed "no recent data" in the header, while the menu under it showed the weekly limit of the Codex login with the same email.

## Investigation

- Its replies name no limits: the account's file held only the time of an answer without any.
- Its token names no workspace and no person. `sub` is another one than Codex's, and the rest is encrypted. OpenAI's docs (developers.openai.com/siwc, "Registration and sign-in") say that neither email nor `sub` identifies a workspace. The user picks the workspace at sign-in, and Business workspaces are offered too.
- So nothing proves which subscription it spends. A weekly window without a 5-hour one was not the problem: it is drawn as any other.

## Decision

The user chose to join by email while that is unambiguous, knowing the number can be wrong. `subscriptionByEmail` in `src/bun/subscription-usage.ts`:

- Joined only while every Codex login known for that email, in a terminal or in dev3 Agent, is in one workspace. A second workspace, or a login whose workspace is unknown, ends it at the next read. Nothing is stored.
- **It only reads** (`assumed`). Its answers and refusals never reach the Codex login: OpenAI lets the user cap one app's weekly share, so it can be refused while Codex has room.
- Limits it reports itself always stand, and a refusal beats the joined number in Auto.
- Header, menu, composer and Auto read the one joined record. The menu and the composer's panel say that the figures come from the Codex sign-in.

## Risks

- Signed in to a workspace dev3 never saw, it shows and weighs another subscription's figures.
- The app's own weekly cap is in no reading, so the chat can be refused with room shown.
- Keeping the Codex login out of Auto does not keep this sign-in out: that needs a proven subscription.

## Alternatives considered

- **The user confirms the link once:** always right. Rejected by the user for the extra step.
- **No join, only "no usage limits reported":** kept for the ambiguous case.
