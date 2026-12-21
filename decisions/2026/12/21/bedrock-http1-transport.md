# dev3 harness Bedrock turns use HTTP/1.1

## Context

During QA of the harness AWS profile picker, the first turns on one Bedrock account failed with
"Unexpected error: http2 request did not get a response" (the AWS SDK's `NodeHttp2Handler` timing out), then later
turns on the same account worked. The AWS SDK's Bedrock runtime client speaks HTTP/2 by default.

## Investigation

A plain script sending `ConverseStream` with the same SDK reproduced it outside dev3: during a bad window, Bun 1.3.13
failed 3 of 4 requests in a Worker and 8 of 8 on the main thread, for both the default profile and the custom-config
copy. So it is neither the custom `AWS_CONFIG_FILE`, nor SSO refresh, nor worker reuse. In the same window the same
requests over HTTP/1.1 (`NodeHttpHandler`) passed 6 of 6. Over the next 8 rounds HTTP/2 failed once (Bun 1.3.13) and
Bun 1.3.14 and 1.4.4 never did, but none of them was tested during the bad window, so a newer Bun is not proven immune.
pi's retry pattern does not match this message, so pi gives up after one attempt.

## Decision

`harnessWorkerEnv` (`harness/account-worker.ts`) sets `AWS_BEDROCK_FORCE_HTTP1=1` (`BEDROCK_TRANSPORT_ENV`) after the
account's env, so every worker's Bedrock client uses pi's built-in HTTP/1.1 path. `piOnlyEnvKeys` keeps the switch out
of the agent's shell, beside the account's AWS file variables. Each ConverseStream is one long request, so HTTP/2
multiplexing bought nothing here.

## Risks

Relies on pi-ai reading `AWS_BEDROCK_FORCE_HTTP1` from `process.env` (`getProviderEnvValue`); a pi update that drops it
silently returns to HTTP/2. A proxy configured for Bedrock already takes pi's HTTP/1.1 proxy branch first.

## Alternatives considered

Adding the message to a retry list (pi owns that pattern, and retries would only hide a broken transport); a hint
mapping the message to "try again" (no longer reachable once HTTP/2 is off); waiting for the Bun upgrade (no evidence
it fixes the bursts).
