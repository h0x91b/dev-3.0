# One settings chip in the dev3 composer, effort saved beside the config

## Context

The first real run of a dev3 conversation (H8 items 4, 5 and 10a) asked for a reasoning-effort control, and for the model menu and the `/usage` notice to stop competing for the composer's one line. pi 1.7.0 takes an effort as `createAgentSession({ thinkingLevel })` and clamps it to the model; `getSupportedThinkingLevels(model)` lists what a model accepts (`["off"]` without reasoning).

## Decision

- **One chip** (`harness/HarnessSettingsChip.tsx`) replaces the model menu and the account label. It names the model and how full the context is; its kit popover holds the model (drill-in `HarnessModelList`), the effort radios, the task's account (read-only: it is fixed at launch) and the usage. `/model`, `/thinking` and `/usage` open it on their section; `/thinking <level>` and `/model <query>` set the value without opening it. Usage is read when the task opens and again at every turn's end, so the chip's percentage stays current.
- **Effort lives in `Task.harnessThinkingLevel`**, not in `configId`. The config id (`mode|model=…`) is parsed by every installed dev3-aware build, and an older one that met an unknown segment would fail the parse and lose the approval mode. A separate field is invisible to older builds (N-2 safe). `harness-conversation.test.ts` ("effort") checks that an old-shape task without the field, and a bogus value, both read as the default.
- **Default never means "the session's last level".** With no pick, `thinkingLevelFor` (`harness/turn.ts`) passes the settings' per-model level, then the global default, then pi's `DEFAULT_THINKING_LEVEL`. It never passes `undefined`, because pi would then restore whatever level the session file last recorded, and an effort picked and cleared would keep running. The contract scenario `thinking-level` covers the pick, the resume and the plain model.
- **A subagent copies its parent's effort** (`subagents.ts`, FIELDS table `thinkingLevel: "copied"`), like the model.
- The effort row shows only when the model lists more than one level. A saved level that the current model lacks checks nothing: pi clamps it, and Default stays reachable by Tab.

## Risks

- A model that the catalog marks as reasoning but whose provider ignores `reasoning_effort` shows radios that change nothing. The list comes from pi-ai's `thinkingLevelMap`, so it is only as accurate as that data.
- The chip's percentage needs the model list, which can lag a fresh account by one list call; until then the chip shows only the model.

## Alternatives considered

- **Separate model and effort controls beside Send**: two triggers on a line that also holds Send, Stop and the account label. Rejected in the PR B UX pass (`docs/ux/UX_DECISIONS.md`, 2026-12-18).
- **Effort inside `configId`**: one field fewer, but not N-2 safe (see above).
- **Keeping the dismissible `/usage` notice**: it pushed the transcript up and went stale at the next turn; the chip's usage section is always current.
