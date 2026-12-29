# One subscription, one usage figure

## Context

The header menu and the terminal agents' Auto knew only what a running Claude Code or Codex reported. A user who works in dev3 Agent on the same subscriptions saw figures hours or days old there, and a window that had reset since was drawn as "0% used". dev3 Agent's own Auto was blind the other way round.

## Investigation

- A Claude Code login names its person and organization (`accountUuid`, `organizationUuid`). A dev3 Agent Claude token is opaque, but dev3 already asks Anthropic's profile endpoint once a day whose it is, and dropped the two ids of the answer.
- The `openai-codex` access token of dev3 Agent names the workspace and the person under the same claims as a terminal Codex login. Checked on real sign-ins: it matched one of five. The `openai` token ("Sign in with ChatGPT") names neither.
- Auto for terminal launches never took the drawn 0% as such. It assumed 10% for a window that had reset, and at most 25 points more for an old open one. So an account that dev3 Agent had used up looked nearly free.

## Decision

- **Joined by the subscription's ids only** (`claudeSubscriptionKey`, `codexLoginKey`): the person and the organization or workspace. An email, a team name or a plan never joins anything, and with one id missing the login stays alone. One person can hold several subscriptions under one email.
  **Superseded in part on 2026-12-29** by `decisions/2026/12/29/chatgpt-sign-in-reads-limits-by-email.md`: "Sign in with ChatGPT" reads the limits of its email's only known workspace.
- `dev3-profile.json` keeps a digest of the two Claude ids, from the daily read that happened anyway. Sign-ins from before join when that read next comes due, within a day. No request was added.
  **Superseded the same day:** a profile stored without the ids counts as incomplete and is read once more at the next look. For up to a day the header showed 27% and the chat 99% of one subscription, and a terminal Auto weighed the 27%. The user agreed to that one request.
- **One join** (`accountUsage` in `subscription-usage.ts`) answers every screen and dev3 Agent's Auto. A second one for Auto left out the other dev3 Agent accounts on the subscription.
- **One row per subscription in the header menu:** `~/.claude` signed in to a managed account's subscription is that account's row. The launch picker keeps both: they are two folders with their own settings. With several accounts the header pill names whose figures it shows.
- `src/bun/subscription-usage.ts` picks, for each window apart, the newest measurement. An open window beats one that has reset. A Claude Code figure without a proven time (`claude-usage-measured-per-session`) loses to one a provider reply dated. Credits and spend limits stay with the login that reported them.
  **Superseded in part on 2026-12-29:** a Codex login's credits, monthly or unlimited, go to every sign-in of its person and workspace, or the header called an unlimited plan "no recent data" while the menu named it. Claude's spend limit stays: it is the gateway's.
- The joined figures go to `AgentRateLimitsReport` on both sides, so the header, its menu, the launch pickers, Auto for terminals, task keep-alive and the chat's meter agree. dev3 Agent's Auto and its "is this account spent" checks read `subscriptionReading`. Keys stay in the host process: not in the report, a log or telemetry.
- A window that has reset since it was measured is `expired`: the menu says "unknown · reset 3h ago" over a dashed track, the pill shows a dash. Same line, no new row. Auto still assumes 10% for it.
- Auto ages each window by its own measurement, since the two can now come from different readings.

## Risks

- A dev3 Agent account with no terminal login on its subscription is in the header menu only while its chat is open (since 2026-12-29).
- An idle subscription's figure is as old as the last reply anybody got on it. dev3 does not poll for it.
- If Anthropic stops sending the ids, new sign-ins stay unjoined and each side shows its own figures.

## Alternatives considered

- **Match by email, team name or plan:** two subscriptions of one person would show each other's figures.
- **"was 64% · reset 3h ago" for a window that has reset:** the old number is the most visible part and says nothing of the present.
