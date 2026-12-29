# One Auto for terminals and dev3 Agent

## Context

"Auto (balanced)" existed twice: `account-router.ts` for terminal launches and `harness/auto-account.ts` for chats, subagents and automations. Both ranked with `routeAccount`, but each kept its own list of launches that had just started and its own memory of nearly full accounts. The user asked for one selector on one set of figures.

## Investigation

On one subscription at 99% by the newest reading and 27% by an old one, beside another at 50%, terminal Auto took the first. The figures were joined by `one-usage-figure-per-subscription.md`; the rest of what each side knew was not. A terminal did not know that a chat had just been refused, a chat did not know that the user kept a subscription out of Auto.

## Decision

- **`auto-selector.ts` is the only caller of `routeAccount`.** What it remembers is kept per subscription, so a chat and a terminal on the same one count together. The two former pickers only list who could do the work and say what happens when nobody can.
- **An exclusion follows the subscription.** An account kept out of Auto, in Settings or for one project, is out for dev3 Agent too, by the provider's ids, never by an email.
- **A refusal is shared only when the provider named a reset.** Then the plan is spent for every login on it. A refused sign-in says nothing of another login on the same subscription.
- **Of two dev3 Agent sign-ins of one subscription** the one that works stands for both.

Three rules the user set for every place alike:

- **The account with more free goes first.** The ranking stays: the lowest 5h use, the week only among those within 10 points. Spending first a week that ends soon was offered and refused.
- **A plan is worked until it really ends.** With nobody under 90% of 5h and over 5% of the week, the least used account that is not at 100% runs. Before, a terminal waited for the reset at 90%, and a chat went on only when it had a single account.
- **Measured accounts first.** One that was never measured is taken by a terminal only, and only while no account has a reading. A single account of dev3 Agent runs unmeasured: there is nothing to choose, and no reading comes before its first reply.

## Risks

- A login whose ids are unknown stands for itself, so its launches are not counted together with a twin's.

## Alternatives considered

- **Give each side the other's lists:** two places to keep the same.
