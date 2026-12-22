# dev3 harness Bedrock AWS profile: region and file stored beside pi's credential

## Context

pi-ai's Amazon Bedrock sign-in asks for a method (select), then for a profile name (free text), and stores
`{ type: "api_key", env: { AWS_PROFILE } }`. Terminal Bedrock agents also carry a region per profile; the harness
had none, and the harness worker strips every `AWS_*` variable of dev3's own env (`privacy.ts`), so pi fell back to
`us-east-1`. A profile kept in a non-default AWS config file was unreachable.

## Investigation

pi passes a stored credential's `env` into each request's options, and `getConfiguredBedrockRegion` reads
`AWS_REGION` from it. The AWS SDK, though, locates its config and credentials files through `process.env` only, so
`AWS_CONFIG_FILE` in the credential env reaches nothing. `RuntimeCredentials.modify(provider, fn)` rewrites one
provider's entry under pi's own auth.json lock.

## Decision

- `sign-in-runner.ts` tags the text prompt that follows the Bedrock method answer `aws-profile` with
  `kind: "aws-profile"`; the modal shows `AwsProfileForm` for it (`HarnessSignInModal.tsx`). The answer carries an
  `env` limited to `BEDROCK_PROFILE_ENV_KEYS` (`shared/aws-profiles.ts`), filtered on the host and again in the worker.
- After pi's login stores the credential, the runner merges that env into it with `runtime.credentials.modify`
  (`withBedrockProfileEnv` touches only an env-only api_key credential).
- `bedrockWorkerEnv` (`harness/accounts.ts`) lifts `AWS_CONFIG_FILE` / `AWS_SHARED_CREDENTIALS_FILE` from that
  credential into the account's worker env; `accountConfig` then retires a worker whose files changed.
  The agent's own shell does not get them (`taskEnvUnset`, `turn.ts` `bashEnv`): its `aws` keeps reading the user's
  `~/.aws`, or whatever the user's shell set.
- Profiles are listed by `listAwsProfiles` (`bun/aws-profiles.ts`): names and regions only, never a key.
- The bundled chunk could never load Bedrock: pi-ai imports it through a variable specifier esbuild cannot follow, so
  every turn failed with "Cannot find module …/bedrock-converse-stream.js". `pi-entry.ts` exports pi's
  `registerLazyBedrockProvider` (a literal `import()`, so the AWS SDK lands in the chunk) and the harness worker calls
  it beside `registerBunOAuthFlows`. The chunk grew 13.9 MB to 15.3 MB; load memory stayed about 68 MB.
- A new Bedrock account is labelled `Amazon Bedrock · <profile>` (`sign-in.ts` `succeeded`), since every one used to
  read "AWS credentials or bearer token".

## Risks

Relies on pi's prompt order and on `ModelRuntime.credentials` being reachable; the contract scenario
`bedrock-profile-sign-in` (real chunk) fails if either changes. A profile name dev3 cannot list can still be typed.

## Alternatives considered

Writing auth.json from the host (races pi's lock and skips its credential sync); a dev3 sidecar file with the region
(a second source of truth beside auth.json); encoding region and file into the answer string (untyped, and pi would
store the whole string as the profile name).
