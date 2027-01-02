# Subagents take Auto by default, and old readings still count

> Partly superseded on 2027-01-02 by `decisions/2027/01/02/bobr-subscriptions-per-provider-and-task.md`: Auto works for the whole task, not for each subagent. The payment rules below stand.

Superseded in part by [subagent-roles-inherit-the-session](../27/subagent-roles-inherit-the-session.md): a role with nothing saved keeps to the chat's account. Auto is the default only for a role with a model of its own.

## Context

A dev3 Agent chat asked which Claude account should run its subagents, though it had used that account all along (user report, 2026-12-26). The card also held about 220 px of nothing and did not say what its buttons did.

## Investigation

- The log names the reason: `differs`. The chat's own role choice was older than one-account-per-provider and named another account than the shared one, so the migration rule asked once per chat. Nothing was lost at a restart. The blue button then saved the account for every chat, which the card did not say.
- The gap was `basis-80`, a width in a row, on a child of a column, where it is a height of 320 px. The open list is a portal and needs no room.
- Auto treated a reading older than 5 hours as unknown. After a night every account was unknown, so Auto would have asked each morning, with nobody there.

## Decision

- **Auto is the default.** `SubagentRouting` calls the launch's own Auto (`auto-account.ts`): same readings, reservations and ties. It takes subscriptions only.
- **A question is left for what costs money or cannot work:** only an API key could pay, no subscription has room, or the account the user keeps to cannot do it. While every subscription is at its limit the subagent waits, the card names the nearest reset, and it starts by itself. An API key is offered only when no subscription is left to offer, never as the main button.
- **A model the user picks to replace a failed subagent may ask for a key too** (2026-12-27). Without that pick, a replacement never trades its subscription for a key. The old rule also applied after the pick, so a Bedrock model ended with "no account is signed in" though one was.
- **"Pay this time" covers one start** (2026-12-27): a Restart of that subagent asks again. It used to reuse the paid account silently. Only an account the user keeps to is not asked about. A yes to the card that says only a key can pay, for one start or always, is checked as it is given (2027-01-02): if that is no longer so, because there is a subscription by then, also one at its limit or kept out of Auto, the key is neither used nor saved. The job starts on the subscription or asks anew, on a card that a second click on the old one does not answer. When the accounts cannot be read, the answer fails and nothing is paid.
- **At a limit the card also moves the job to another model and account** (2026-12-28). The pick covers this start; ticking "Keep this model" saves the model for the role, in this chat when the chat has its own choice for it (or for any role waiting on the same card), else for every chat. Only the jobs the user saw move; one that joins during the click goes on waiting, and so does a follow-up, which has a session of its own model. If a subscription chosen this way is refused later, a key kept for that provider does not take over by itself: the card comes back, with the other subscriptions first. The account is never saved there, because accounts are kept per provider, not per role, and saving one would change every other role on that provider. Keys of other providers are listed too, after subscriptions and never as the main button. The host refuses a key unless the answer says the user saw it pays by key.
- **A provider's only account is listed in Settings when it is paid** (2026-12-27): Auto never takes it, so keeping to it is a real choice, and one made on the card can be taken back.
- **An account that refuses the very first request** hands over to the next subscription. Any tool call, or part of a reply, keeps the subagent where it is.
- **A kept account** is an entry with `pinned: true` in `harness-subagent-accounts.json`. Auto chosen by hand is `accountId: "auto"`.
- **Old choices:** a subscription saved without `pinned` reads as Auto, because neither the card nor the settings offered Auto then, so a real pin cannot be told from a forced answer. Settings names that account beside Auto. An API key the user agreed to stays. Files are read as they are, never renamed or deleted.
- **A reading counts at any age** (for launches too). A window past its reset is free; one before it keeps its last value. A week last seen full is skipped until it resets, so a paid remainder is not reached this way. Of accounts never measured, subagents take the chat's own; otherwise they ask.
- With limit tracking off, a reply paid as extra usage still takes the account out of Auto, in memory only.

## Risks

- Usage outside dev3 since the last reading is not seen. The first reply corrects it.
- Someone who meant their old choice as a pin moves to Auto until they pick it again. Only among subscriptions, so it costs no money.
- An older dev3 on the same folder reads `"auto"` as a removed account and asks.

## Alternatives considered

- **Keep old choices as pins:** the reporting user would have stayed on the behaviour he asked to end.
- **Ask when nothing was measured for 5 hours:** work planned for the night stands still, as on 2026-12-25.
- **Take any unmeasured account:** it may be past its plan, on paid extra usage.
