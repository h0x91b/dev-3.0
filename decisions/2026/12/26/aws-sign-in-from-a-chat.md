# Sign in to AWS from a dev3 Agent chat

The subagent gap described below was closed by `decisions/2026/12/28/subagent-aws-sign-in.md`. The main-chat flow is unchanged.

## Context

An expired AWS SSO session stopped a dev3 Agent chat on Amazon Bedrock with a general "failed" card. Terminal Claude has `awsAuthRefresh` for this (`decisions/2026/11/08/bedrock-sso-refresh-managed-settings.md`); dev3 Agent had nothing.

## Investigation

The AWS SDK fails on an ended session before it sends a request, so there is no HTTP status, only its text. Every SSO case it words itself names `aws sso login`; a session AWS closed answers `Session token not found or invalid`. Within one process the SDK keeps `~/.aws/config` but reads the SSO token file each time, so a resumed chat sees the new token without a new worker.

## Decision

- `src/bun/harness/provider-auth.ts` marks such a failure `sign-in` with `session: "aws-sso"`, for the Bedrock API only.
- `src/bun/harness/aws-sign-in.ts` runs `aws sso login` on the profile the account uses, or on the one its `source_profile` chain leads to. Chats on one SSO session share one login and all go on after it, through the same path as Retry.
- The login opens by itself only where dev3 has a browser, somebody used the computer in the last five minutes, and the chat did not go on from such a failure only to fail again before any answer. A sign-in that was cancelled, failed or timed out is remembered for its SSO session: from then on, for every chat on it, only the card's button starts one.
- In a remote browser the login prints a link and a code instead (`--use-device-code --no-browser`, or `--no-browser` alone on an AWS CLI that lacks the flag): the default flow answers to the host computer only.
- The card says the reply goes on by itself only where the host would take the run up again (`action: "retry"`). After a failed `/compact`, or where steps may have run, the user signs in and sends the next message.
- The clock never retries such a failure. Only a sign-in, Retry or a new message does.

## Risks

A changed SDK wording brings back the general card. Waiting chats are kept in memory: after a dev3 restart the card's button still works, but a login finished outside dev3 needs Retry. Cancel stops the sign-in, not the wait: a chat goes on when a later sign-in to its session succeeds. Quitting dev3 stops a started `aws sso login`; a `dev3 remote` that restarts to update itself leaves it to end within ten minutes. A subagent that fails this way under a parent on another account shows no card.

## Alternatives considered

Checking the session before each task: it costs a call per launch and still misses a session that ends midway. The SDK's own SSO OIDC login: dev3 would have to hold AWS tokens.
