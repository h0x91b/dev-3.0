# A notice before the Claude subscription sign-in

> Superseded on 2026-12-28 by `decisions/2026/12/28/one-line-before-the-claude-sign-in.md`: one line replaces the step. The terms quoted here still stand.

Supersedes the "dev3 does not build this" part of `decisions/2026/10/16/claude-subscription-in-third-party-harnesses.md`.

## Context

dev3 Agent offers a Claude subscription sign-in through its runtime. Anthropic's terms (code.claude.com/docs/en/legal-and-compliance, read 2026-12-27) do not permit third-party developers to offer Claude.ai login or to route requests through Free, Pro, Max or Ultra credentials, and allow enforcement without prior notice. The account at risk is the user's, and nothing in the app said so. Meta's page (dev.meta.ai/docs/muse-code/subscriptions, same day) says its subscription credential "is for use with Muse Code only".

## Decision

The maintainer keeps the sign-in and makes it an informed choice (2026-12-27). A person who picks it reads a notice before anything starts: the terms do not allow it, Anthropic may limit or close the account, the safe ways are an API key here or the provider's own CLI in a terminal. The focus is on the API key.

- One place: every entry (Settings, the launch picker, the model menu of a chat) opens `HarnessSignInModal`, so the notice lives there, in `SignInNotice.tsx`. A new subscription with such a limit is one more row in its table.
- An account that already has this sign-in gets one line beside the choice, not a second step. Connected accounts are never interrupted.
- API keys get no notice.
- Meta's notice says only that the subscription is for Muse Code: its page names no consequence for the account, so the notice claims none.
- The text states the terms and the possible outcome only. It does not say how often accounts were closed: dev3 cannot know.

## Risks

- The notice informs the user; it does not make the sign-in permitted. dev3 itself still offers what the terms rule out.
- The terms may change. Read both pages again before rewording the notice.

## Alternatives considered

- **Remove the sign-in.** Rejected by the maintainer: whether to take the risk is the user's choice.
- **A line of small print in the list.** Rejected for a first sign-in: easy to miss before an outcome this costly.
- **A checkbox to accept.** Rejected: two named buttons already make it a choice.
