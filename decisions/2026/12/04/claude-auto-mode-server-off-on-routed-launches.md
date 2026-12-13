# Turn off Claude Code's auto-mode server check on routed launches

## Context

Since v2.1.278, a Claude Code session in auto mode whose `ANTHROPIC_BASE_URL` points at a gateway asks the
server to run the safety classifier. It sends the `dangerous-tool-use-*` `anthropic-beta` value together with a
`safeguards` body field, and expects `safeguard_results` back. When a response comes back without them, Claude
Code falls back to its own billed classifier and holds the first checked action behind a notice naming the
gateway host (h0x91b/dev-3.0#2496: "requests go through 127.0.0.1:32123").

## Investigation

Only presets with `modelRoles` go through the sidecar (`applyModelRoleLaunch`). Built-in presets launch direct.
On an isolated Bifrost v1.6.10, the `/anthropic` route forwarded the beta value, `safeguards` and
`safeguard_results` verbatim only for the native `anthropic` provider with a `claude-cli` user agent. A probe
with a curl user agent was stripped, which is a false negative. Custom Anthropic-format providers and converted
providers (OpenRouter, OpenAI) drop all three. And no proxy can fix a non-Anthropic upstream: only Anthropic's
API runs the check.

## Decision

`claudePlan` (`src/shared/model-catalog.ts`) sets `CLAUDE_CODE_AUTO_MODE_SERVER=0` unless every bound slot is
served by a native `anthropic` catalog provider. Mixed bindings get it too: one slot without results drops the
whole session into the fallback. Where Claude Code still has its own classifier, it then classifies with its own
requests, which go through the sidecar to the routed model and are billed by that provider. A preset's own
`envVars` still win: preset → Advanced → env vars `CLAUDE_CODE_AUTO_MODE_SERVER=1` restores the default.

## Risks

Measured against Claude Code 2.1.336. The local classifier is already optional there: the binary carries an
`own_switch_off` outcome ("Claude Code no longer has a check of its own to use instead"), switched by a remote
feature value, not by version alone. Where it is off, `=0` does not remove the prompts: every checked action
asks, and the notice tells the user to remove the variable from their shell or settings file, where they will
not find it because dev3 injected it. Without `=0` the same session asks too (`not_served`), so this is not a
regression, only a less accurate message. `CLAUDE_CODE_AUTO_MODE_SERVER` is documented as temporary. Once the
local classifier is gone everywhere, auto mode cannot work on a non-Anthropic route whatever dev3 does, and the
honest follow-up is to stop offering auto mode for such presets. Streaming pass-through on the all-Anthropic
route was not measured, only non-streaming.

## Alternatives considered

- Route all-Anthropic bindings through `/anthropic_passthrough`: not needed, because `/anthropic` already passes
  Claude Code traffic through, and that route does not resolve catalog aliases.
- Launch all-Anthropic bindings without the proxy: it puts the raw key in the agent's env and loses per-task
  cost accounting.
- Seed the "Best value" presets outside auto mode: left to the user as a product call.
- Docs only: the default routed setup would keep showing the notice.
