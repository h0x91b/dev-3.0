# Bobr, dev3's built-in agent, picks the account first, then one of its models

Supersedes `decisions/2026/12/23/chat-model-first-picker.md` and the picker part of `decisions/2026/12/23/dev3-auto-account-by-usage.md` on the order of the two picks. Extends `decisions/2026/12/28/chat-model-sign-in-filter.md` and moves the button of `decisions/2026/12/28/model-picker-connects-a-provider.md`.

## Context

The picker was model first because people had to guess which account had a model. That list mixed every account's models, and the accounts below it needed notes about why one of them could not run the pick. The chat then gained an account filter, so two orders existed side by side.

## Decision

- **Account, then model**, in the launch window and in the chat. The current account is already selected and its models are listed, so changing only the model takes no extra step.
- **One row per sign-in**, not per account: each pays its own way, so a model picked under a row never changes who pays.
- **All accounts** answers the guessing problem: one more entry in the account list, with every model. The pick is final when one account can run it; dev3 asks when several can, a Bedrock model in another region included, while a list is still loading, or when the current account's own list could not be read and another would take over its model. The question follows the accounts as they answer or go. In the launch window it opens the Model list and is never stored: closing the list changes nothing.
- **Auto** stays an entry of the launch window's account list. It lists the models a subscription can run. Picking it keeps the current model until every signed-in account's list was read and confirmed; a model kept under a provider no subscription has then moves to the subscriptions' one, never while a list of the stored provider is unknown. Auto is also an answer when a favorite leaves the account open.
- **An account picked by hand is final**: it ends a favorite that still waits for the lists.
- A newly picked account in the launch window keeps the model if it has it (a Bedrock account under its own name for it), else takes the account's default, and its Model list opens on that model at once, the same for every account pick: a changed model is seen, and closing the list keeps it. With no default the user picks; an account of several sign-ins starts on the picked one's leading model instead, as its own default could pay with another. In the chat nothing is saved until a model is picked.
- Accounts that lack a model are not listed with a reason any more: under one account the question does not come up. **Connect a provider…** stays, under the models of the account it adds to, in both pickers.

## Risks

- A sign-in of several whose models could not be read has no row until they are: without a model of its own, picking it could only start on another sign-in.
- A saved favorite or default can still name a model its account no longer has. The launch window then says so and blocks Launch, as before.
- Under All accounts a model that only an API key serves is taken at once. Its row carries the account list's **API** tag, so who pays is known before the click.
- A listed model of a provider dev3 knows no sign-in for appears under every sign-in of its account.

## Alternatives considered

- **Confirming an API key pick**: one more step each time, for what the tag says earlier.
- **All accounts as a stored choice**: the field would then not say who runs the launch.
- **One row for an account with several sign-ins**: a model pick could then move from a subscription to an API key unseen.
