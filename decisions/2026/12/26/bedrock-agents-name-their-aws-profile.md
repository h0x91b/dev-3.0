# A Bedrock agent names its AWS profile, not a Claude login

## Context

"Claude · Bedrock" showed the active Claude login beside the launch, though AWS pays for it. Its AWS profiles had to be typed into the agent's settings first. In dev3 Agent, a Bedrock account under a direct Claude model read "No Claude sign-in" with an Add button, so it could not be picked.

## Decision

- `agentAwsProvider` (`src/shared/llm-provider.ts`) says whether an agent runs on AWS. The picker then shows `AwsProfileField` in place of `AgentAccountIndicator`, on every surface. Bug hunters and column agents start on "Same as the task"; an agent that does not have that profile says so and runs on the project env.
- Auto never routes such a launch: a Claude login at its limit must not delay or refuse what AWS pays for, and keep-alive does not wait for it either. A login picked for another agent is dropped when the user switches to this one; the login a task already ran on with the same agent stays, because its config folder and env go with it. An approval dialog drops a requested login for such an agent (`withoutHiddenLogin`), also from what an unanswered dialog launches: nobody can approve what is not shown. A start-after that a person approved ahead of time shows no dialog and keeps it. The active Claude account still supplies the config folder.
- The field offers the agent's own profiles, then the rest from the AWS files on this computer (`listAwsProfiles`, names and regions only). Picking one of those saves it on the agent through `addAgentAwsProfile`, so the storage of `decisions/2026/11/05/bedrock-per-launch-aws-profile.md` is unchanged. A name already used for another profile gets a number, never the other's account.
- In Settings the field sets the agent's `defaultProfile`, and a found profile goes in through that screen's own agent list: it saves the list whole and would erase one written beside it. Project Settings follows `agentsUpdated` (`useAgents`), and the picker never clears a pick while the agents are still loading: a list without the new profile would erase it from the saved column.
- dev3 Agent offers a Bedrock account for a direct model when it has the same one (`bedrockTwin`, `global` first). The user's click switches model and payer together; Auto never does it.

## Risks

`listAwsProfiles` now answers with dev3 Agent switched off too: terminal agents need it. Only the default AWS files: another config file still needs dev3 Agent on. Profile names are blurred in streamer mode.

## Alternatives considered

Hiding the login without a replacement: the user still could not tell which account pays. Showing the found profiles without saving the pick: a resume could not resolve it.

**Update 2026-12-26:** the field lists the Bedrock accounts from Settings → Accounts first, then the profiles found in the AWS files: `decisions/2026/12/26/one-bedrock-account.md`.
