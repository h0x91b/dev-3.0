# Claude session events run in shadow mode before they may move a card

## Context

Hooks tell dev3 most of what a Claude session does, but not everything: Esc and "No" fire no hook, and an approved command keeps the card in Has Questions until it finishes. Mods offer `session.state`, `turn.start`, `turn.complete` and `session.stop`. Before they replace any guess, they have to prove that they miss nothing the hooks see.

## Investigation

- The observer passes `claude plugin validate` and `claude plugin test` on 2.1.352 and 2.1.355. The engine allows one hook per event in a module, so `session.start` is shared with the inbox. The test kit cannot answer `session.load` with a new id, so that path is tested only on fakes.
- `claude-lifecycle-shadow-turns.test.ts` runs 300 scripted turns through the real mod source, CLI forwarder and hook handlers. The mod missed nothing there. **The script follows the documentation, not a live session**: event order, folding of quick changes and the hooks fired on a refusal are unverified.

## Decision

- `src/shared/claude-lifecycle-mod.ts` adds observers to the one dev3 mod when `claudeLifecycleShadow` is true in `settings.json`. Without it the mod is byte for byte the same. There is no control in Settings on purpose.
- Events are fixed words, times and ordinals (`src/shared/claude-lifecycle.ts`), checked again in the CLI and the app. They go in batches, at most one process per 500 ms, over the socket the hooks use. Switching the setting off silences running sessions at their next report.
- `src/bun/claude-lifecycle-shadow.ts` runs the hooks through a second `ClaudeApprovalState` per conversation, so both sides are judged by the card's own rules. A change only the hooks saw within 5 s is a miss and makes `ready` false. A change only the mod saw needs a known cause, or `ready` is false too.
- `agent.spawn` and `agent.report` are not hooked: they can refuse a spawn or take a report. Subagents are followed by `turn.*` events with an `agentId`.

## Risks

- A change that Claude folds away, such as a dialog closed within milliseconds, looks like a miss. That is meant to stop the rollout until someone looks.
- The last events before exit can be lost, because exit is never delayed. Hooks still report the end.
- After repeated crashes of unknown origin Claude turns off all third-party mods, so hooks must stay as the fallback after any switch.

## Alternatives considered

Moving cards from the events right away (nothing to compare with), one process per event (about 60 ms and 50 MB each), and reading Claude's `<pid>.json` more often (undocumented, and it carries no reason for a stop).
