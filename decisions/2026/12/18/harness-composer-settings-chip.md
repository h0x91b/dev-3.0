Partly superseded on 2026-12-21 by `decisions/2026/12/21/chat-account-switch.md`: effort is a stepped slider with a separate Default reset, and the account is switchable.

Partly superseded on 2026-12-23 by `decisions/2026/12/23/chat-model-first-picker.md`: the models of every account are listed first, then the accounts that serve the chosen one; the chip names the model instead of "Account default".

# One settings chip in the dev3 composer, effort saved beside the config

## Context

The first real run of a dev3 conversation (H8 items 4, 5 and 10a) asked for a reasoning-effort control, and for the model menu and the `/usage` notice to stop competing for the composer's one line. pi 1.7.0 takes an effort as `createAgentSession({ thinkingLevel })` and clamps it to the model; `getSupportedThinkingLevels(model)` lists what a model accepts (`["off"]` without reasoning).

## Decision

- **One chip** (`harness/HarnessSettingsChip.tsx`) replaces the model menu and the account label. It names the model and how full the context is; its kit popover holds the model (drill-in `HarnessModelList`), the effort radios, the task's account (read-only: it is fixed at launch) and the usage. `/model`, `/thinking` and `/usage` open it on their section; `/thinking <level>` and `/model <query>` set the value without opening it. Usage is read when the task opens and again at every turn's end, so the chip's percentage stays current. The percentage is the last measured context against the window of the model the *next* turn runs, so right after `/model` it reads as "will it fit", and it can pass 100%. The popover is a settings panel, not a menu: its buttons carry `data-popover-keep-open`, the effort radios take their arrow keys in the capture phase so the kit's Up/Down handling does not step twice, and Escape in the model list goes back instead of closing.
- **Effort lives in `Task.harnessThinkingLevel`**, not in `configId`. The config id (`mode|model=…`) is parsed by every installed dev3-aware build, and an older one that met an unknown segment would fail the parse and lose the approval mode. A separate field is invisible to older builds (N-2 safe). `harness-conversation.test.ts` ("effort") checks that an old-shape task without the field, and a bogus value, both read as the default.
- **Default never means "the session's last level".** With no pick, `thinkingLevelFor` (`harness/turn.ts`) passes the settings' per-model level, then the global default, then pi's `DEFAULT_THINKING_LEVEL`. It never passes `undefined`, because pi would then restore whatever level the session file last recorded, and an effort picked and cleared would keep running. The contract scenario `thinking-level` covers the pick, the resume and the plain model.
- **A subagent copies its parent's effort pick** (`subagents.ts`, FIELDS table `thinkingLevel: "copied"`), like the model. With Default, the child resolves the default of its own model, which can differ from the parent's.
- **"Account default" resolves to the launch default.** `listHarnessModels` returns the models in `dev3ModelOrder`, the order whose head a no-model turn runs (`launchDefault`), so the chip reads a no-model task's levels and window off the head instead of waiting for the first reply. The chip and its Model row name that head ("Account default · <model>"), so it is plain which model the percentage and the levels belong to. Because that order interleaves providers, `HarnessModelList` groups rows by provider in first-appearance order, one header each.
- **The Launch dialog picks it too** (`AgentConfigPicker` Effort row, `LaunchVariant.harnessThinkingLevel`). The levels come from the dev3 model list (`LiveModel.thinkingLevels`). `undefined` keeps the task's own level and `null` is Default; a retry starts on the task's level. A visible row stores exactly what it shows, so the launch runs what the row says: a level the new model lacks is clamped the way pi clamps it (`clampEffort`: nearest level up, then down), and `undefined` resolves to the task's level, in the Launch dialog and in an agent's launch approval (the host sends the target's level as `AgentLaunchRequest.taskThinkingLevel`, because the target may sit on another board); a task with no stored level starts on Default. The value is cleared only for another agent or for a listed model without levels, never while no model is picked yet, because auto-pick sets the model a moment later. A start-after follow-up of a dev3 task inherits the effort with the model (`prerequisiteVariant`).
- The effort row shows only when the model lists more than one level; otherwise the panel says the model takes no effort setting. A saved level that the current model lacks checks nothing: pi clamps it, and Default stays reachable by Tab.

## Risks

- A model that the catalog marks as reasoning but whose provider ignores `reasoning_effort` shows radios that change nothing. The list comes from pi-ai's `thinkingLevelMap`, so it is only as accurate as that data.
- The chip's percentage needs the model list, which can lag a fresh account by one list call; until then the chip shows only the model.

## Alternatives considered

- **Separate model and effort controls beside Send**: two triggers on a line that also holds Send, Stop and the account label. Rejected in the PR B UX pass (`docs/ux/UX_DECISIONS.md`, 2026-12-18).
- **Effort inside `configId`**: one field fewer, but not N-2 safe (see above).
- **Keeping the dismissible `/usage` notice**: it pushed the transcript up and went stale at the next turn; the chip's usage section is always current.
