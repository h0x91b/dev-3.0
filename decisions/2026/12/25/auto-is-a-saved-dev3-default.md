# Auto is a saved default for dev3 Agent, kept in the settings beside the account registry

> Partly superseded on 2027-01-02 by `decisions/2027/01/02/one-bobr-account-default.md`: Auto no longer depends on the default agent, Settings → Accounts and the usage menu set it too, and the host alone writes it. Later the same day `decisions/2027/01/02/bobr-subscriptions-per-provider-and-task.md` made it a setting per provider.

> Auto here is the account, not a permission mode. The mode a new task starts in is settled in `decisions/2026/12/28/new-dev3-tasks-start-in-bypass.md`.

## Context

The launch dialog offered Auto (by usage) for dev3 Agent, Settings did not. The default account lived only in the dev3 account registry (`harness-accounts/accounts.json`), whose `defaultId` must name a real account.

## Investigation

Terminal agents have no such gap: their account line in Settings already offers Auto and saves `autoAccountDefault`. `addHarnessChat` never settled Auto, so an added chat on Auto was refused as "not signed in"; a default of Auto would have met that every time.

## Decision

- **Default agent**: `defaultLaunchAccountId` is `"auto"` or absent. Absent means the registry's default, so nobody is moved, and a fixed pick in that row still sets the registry's default, which Settings → Accounts shows too.
- **Coordinator agent**: `coordinatorLaunchAccountId` holds `"auto"` or an account id, so a pick there no longer changes everyone's default. With no dev3 pick of its own the row follows the default agent's account, as it follows its model.
- **Dialogs carry the value** (`dev3SwitchStart`, `onDefaultDev3Account`), so what is shown is what is sent. Starts with no dialog get it in `adoptDev3Launch`, agent requests in `requestAgentLaunchApproval`, automations through `launchDefault`. Each settles Auto at that launch.
- An automation saved with an explicit dev3 pick and no account keeps the registry's default it was saved on.
- **Both keys are also kept in `dev3-launch-accounts.json`**, like the Auto exclusions, and read back when `settings.json` lost them while dev3 is still the pick. It can go once builds without the keys are gone.
- A model change never moves a saved account. With no model Auto stays and asks for one.
- For Auto, `readCoordinatorDev3Block` blocks only when no subscription runs the model; a spent limit is refused by the launch itself, with its own message.

## Risks

- An older build ignores both keys and launches on the registry's default (run and seen). A fixed account picked there does not end Auto here.
- With several accounts and no recent reading, Auto refuses to guess, so an unattended start can fail until one of them has answered. This was already so for Auto picked by hand.

## Alternatives considered

- **`defaultId: "auto"` in the registry**: an older build finds no such account and silently takes the first signed-in one, an API key included.
- **`settings.json` alone**: tried first. An older build saves that file without the keys, so one launch there wiped Auto without a word.
