# One Bedrock account for the terminal agents and dev3 Agent

## Context

Bedrock was set up twice: as an AWS profile on each terminal agent, and as a sign-in of a dev3 Agent account. Someone new to dev3 had no terminal agent on Bedrock at all and had to build one.

## Decision

- **The dev3 Agent account is the one record.** Its `auth.json` already holds a profile, a region and the AWS file, never a key (`src/bun/bedrock-accounts.ts`). There is no new store, so an older dev3 reads it as before. Adding and listing works with dev3 Agent switched off.
- **A terminal agent keeps a copy** of the picked account in its own `profiles`, as in `decisions/2026/11/05/bedrock-per-launch-aws-profile.md`. Launch, resume and older versions resolve it there. Removing the account leaves that copy, and the dialog says so.
- **The first account adds the agent "Claude · Bedrock"** when no Claude agent runs on Bedrock. It is a user's agent (`isDefault: false`) with `presetsFrom`, so it gains the built-in's later presets. Settings adds it to the list it holds, because it saves that list whole.
- **A favorite stores its account** and the account is part of what makes it one favorite: the same model on two AWS accounts is two favorites. If the account is gone, applying it says so and nothing pays in its place unasked.
- **Model and region are two choices** in dev3 Agent as well. The model id still carries the region; only the rows are grouped (`onePerRegionModel`). A test holds the terminal's region table to the model list dev3 Agent ships.
- **A refused region is the user's move.** The card offers two other regions. The retry names the new model itself (`retryHarnessTurn.model`), since a retry otherwise returns to the route of the failed run. The host takes only the same model in another region, on the same account.
- **AWS sends rejected keys as a 403 too.** They are told apart by the error's name, so the card does not blame the region for them.

## Risks

An older dev3 that saves its settings drops the account from favorites, and reads an `au` or `ca` region as the agent's default preset. It also ignores the AWS files an account names, so a terminal agent there reads the default `~/.aws` ones. In a terminal the agent's own program talks to AWS, so dev3 cannot see a refusal there.

## Alternatives considered

A store of its own for Bedrock accounts: a third place to keep in step, unknown to older versions. Resolving the account at launch instead of copying it: an older dev3 could not resume the task. Moving to another region by itself: regions differ in price and in where data goes.
