# Every coordinator starts on the Coordinator agent setting, dev3 Agent by default

## Context

The Default agent picker offered dev3 Agent and the Coordinator agent picker did not. A coordinator's Launch dialog then ignored the setting and proposed dev3, while a start without a dialog used the setting. The user wants one choice, dev3 Agent in Bypass by default.

## Investigation

`coordinatorAgentId` is written only by its picker, never by dev3, so a saved value is always a pick. But that picker could not offer dev3, so Claude on a stock preset may mean no more than "the usual one", and nothing on disk tells the two apart.

## Decision

- `coordinatorStartDefault` (`src/shared/coordinator-launch.ts`) is the only answer to "what does a coordinator start on". The Launch dialog, the CLI approval with or without a watcher and `adoptDev3Launch` (starts with no dialog) all use it. Migrate to dev3 takes the setting's mode and model.
- **Storage.** `coordinatorAgentId`/`coordinatorConfigId` stay a terminal pick, which older builds read and which is the fallback. `coordinatorLaunchAgentId` holds the last pick made where dev3 is known, `coordinatorLaunchConfigId` a dev3 pick's mode and model.
- **Saved picks (approved by the coordinator for the user, 2026-12-24).** Nothing saved, an agent that is gone, or a pre-dev3 pick of Claude on a preset dev3 itself shipped as a default (Auto Medium of Fable 5.1, Opus 5.6, 5.5 or 5) means dev3. Any other saved value is kept. A pick made with the new picker always sticks. Nothing is rewritten on disk.
- **Usable.** dev3 must be on (the Canary default counts) and able to start: the account the start runs on is signed in and lists the model (`coordinatorDev3Block`). Otherwise the terminal agent starts, the setting keeps showing the choice and says why. A model list that cannot be read is no answer, so it does not block.
- Someone else's code: a dev3 pick for coordinators decides the mode; with none, an Ask saved on the default agent still holds.

## Risks

- Someone who chose stock Claude on purpose must pick it once more.
- A default account that is signed out sends coordinators to the terminal agent even when another account is signed in: dev3 never moves work to another payer by itself.
- An older build's settings save drops the two new keys. A dev3 pick then reads as the saved terminal pick, or as dev3 when that is stock or absent.
- A start without a dialog waits for the account's model list, at most 15 s.

## Alternatives considered

- **dev3 in `coordinatorAgentId`**: older builds would resolve no agent, and the terminal fallback would be lost.
- **Every saved value wins**: leaves the reporter on the agent he could not change.
- **Show the fallback in the picker while dev3 cannot start**: picking another dev3 model there would be impossible.
