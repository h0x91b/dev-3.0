# Bobr has one account default, whichever agent is the default one

> Partly superseded on 2027-01-02 by `decisions/2027/01/02/bobr-subscriptions-per-provider-and-task.md`: the one default of a whole account became a setting per provider, and a task keeps what it started with.

## Context

Auto for Bobr was saved by the Default agent row only, and only while Bobr was the default agent. Settings → Accounts did not know of it, so its Default badge could name an account no launch used, and another agent picked as the default wiped Auto.

## Decision

- `defaultLaunchAccountId` ("auto" or absent) stands on its own: `savedDev3Account()` gives it to every new Bobr launch, a coordinator with no Bobr pick of its own included. It no longer depends on `defaultLaunchAgentId`.
- The host alone writes it, through the `setDefaultHarnessAccount` RPC: `"auto"` turns it on, an account id sets the registry's default first and then turns Auto off. `saveGlobalSettings` keeps the stored value, so a window's older snapshot cannot move who pays.
- `HarnessAccountsState.autoDefault` carries it to the screens; `dev3DefaultChoice()` is the one rule for which row is the default.
- The registry still never holds "auto" (`decisions/2026/12/25/auto-is-a-saved-dev3-default.md`).
- The header's usage menu opens on Bobr's own figures where no terminal login has any; otherwise somebody with Bobr alone could not reach it.

## Risks

- A build from before this record drops Auto when it saves settings while another agent is the default. New launches then use the registry's default account, which the screens show.
- Auto without a saved model is unchanged: a start with no dialog is refused, and a coordinator with no pick of its own starts on its terminal agent. Auto can now be turned on without picking a model, so this is easier to reach.

## Alternatives considered

- **Auto shown only while Bobr is the default agent**: the row would be dead for everybody who starts on Claude Code.
- **Each screen writes the settings itself**: two writes for one choice, and a stale snapshot could undo it.
