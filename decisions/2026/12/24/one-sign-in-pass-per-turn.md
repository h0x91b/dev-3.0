# One sign-in pass per turn, and nothing kept between turns

## Context

Each dev3 Agent turn, and the model list read before it, builds pi's `ModelRuntime` for the account. With 100 chats at
work this was 15 % of the worker's CPU (bench of <seq:3303>). The first idea was to keep the built registry until a
sign-in, a token, `models.json` or another source changed.

## Investigation

Measured on pi 1.7.0 with 44 providers and 1,702 models, CPU including background work: 9 to 10 ms per runtime. Reading
the files and composing the providers takes 2 ms of it. The rest is one job done three times: `ModelRuntime.refresh()`
checks the sign-in of every provider and lists its models. pi calls it at creation and again in the background for each
`registerProvider()`, and dev3 registers the Anthropic, Bedrock and ChatGPT models it adds. One pass costs about 1.3 ms.

## Decision

- `createExtendedRuntime` (`src/bun/harness/account-dir.ts`) creates the runtime without pi's pass, shadows `refresh` on
  that one object while dev3 adds its models, then gives it back. The turn and the model list each call
  `getAvailable()` once afterwards. About 3.3 ms instead of 9 to 10.
- An account whose `models-store.json` holds lists pi stored itself still gets pi's own refresh at creation: only that
  restores them.
- Nothing is kept. Every runtime is built from the files, the environment and the ChatGPT list of that moment, so no
  change of an account needs to be noticed. The check for `"!command"` values runs before each one, as before.
- `in-memory/account-runtime.test.ts` compares the result with pi's own way after each kind of change.

## Risks

- `refresh` is shadowed on the assumption that `registerProvider` calls it through `this`. If a pi upgrade changes that,
  the passes come back and the test that counts them fails; nothing is wrong, only slower.
- Until `getAvailable()` returns, no provider counts as signed in, so a caller that forgets it refuses work.

## Alternatives considered

- **Keep the registry while its sources are unchanged.** Saves at most 1.3 ms more per runtime. It needs every source
  named (four files, the environment, Google's credentials file, the ChatGPT list), and one missed source could show a
  sign-in that is gone.
- **Share one runtime between turns.** Turns change it: `holdToSubscription` replaces `getAuth`, `guardProviderAuth`
  replaces `streamSimple`, extensions register providers. One chat's payment rule would act on another.
