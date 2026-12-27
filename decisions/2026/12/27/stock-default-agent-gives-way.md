# A default agent nobody chose gives way to one that is signed in

## Context
A new installation saves Claude as the default agent. A person who signs in only to ChatGPT or Codex still gets Claude preselected, and his first task stops at a login prompt.

## Investigation
On disk a stock Claude and a Claude the user picked are the same: `settings.ts` writes the default at the first start. Nothing can tell them apart later, so an existing install cannot be judged.

## Decision
- A new installation (no `projects.json`, no `data/`) also saves `defaultAgentStock: true`. Older installs never get it and never change.
- While it stands, `settleStockDefaultAgent` (`rpc-handlers/settings-config.ts`) looks when the settings are read and when a dev3 Agent sign-in lands. Claude that can run settles the question and stays. Otherwise dev3 Agent with an account wins, then Codex, Gemini, Cursor, OpenCode, Copilot, each only on evidence of a sign-in (`harness-readiness.ts`). Nothing signed in: nothing changes and dev3 looks again later.
- The result is saved as an ordinary default and the mark goes. Any choice of default agent, preset or account in Settings removes it too, for good.
- dev3 Agent goes to `defaultLaunchAgentId`, never to `defaultAgentId`, which terminal paths and older builds read. Its mode is the one a pick in Settings saves; a first task's permission mode is decided where that task is made.
- Claude counts as signed in through a cloud provider, a token, a key helper or an API profile too. The first-run sandbox reads the same probe, so it no longer blocks those people.

## Risks
- A key exported only in the user's shell profile is invisible to a desktop start. Such a new user who is also signed in to Codex gets Codex.
- An older build drops the mark on its next save. That only turns the feature off.
- With nothing signed in, a new install looks up the agent programs on each settings read, shared while one look is running.

## Alternatives considered
- **Judge every install by "still the stock default"**: would override people who want Claude and are signed out for a moment.
- **Compute it at each launch, save nothing**: the default would jump when a login expires.
