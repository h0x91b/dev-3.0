# Claude 5.6 on Bedrock for dev3 Agent

`global.anthropic.claude-opus-5-6` and `claude-sonnet-5-6` join `BEDROCK_FLOOR_MODELS` (`decisions/2026/12/21/bedrock-harness-floor-models.md`), copied from their 5.5 siblings. On 2026-12-26 both answered through pi's Bedrock code in us-west-2, at low and max effort. Anthropic lists Opus 5.6 with the limits and prices of 5.5.

`NOT_NEWEST` in `src/shared/agent-live-models.ts` now covers Bedrock too: without it both would have become the default of every account that holds a Bedrock sign-in, and moved who is billed. They are the user's pick.

The `us.` profiles are listed too. AWS lists both as active (`aws bedrock list-inference-profiles`, us-west-2, 2026-12-26), but the one account they were tried on may not call them under its organization policy, so no answer was seen. They are a choice: such an account gets the refusal from AWS. AWS lists no EU or Japan profile for 5.6.
