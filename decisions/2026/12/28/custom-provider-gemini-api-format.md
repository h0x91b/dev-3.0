# Custom catalog providers can speak the Gemini API

## Context

Claude Code on a Gemini model behind a corporate LLM gateway, set up as a `custom` provider with the OpenAI format, failed on the second turn of every tool call: `API Error: 400 Invalid thought signature.` (or `Invalid value at 'contents[1].parts[0].thought_signature'`). The first turn worked, so any session that used a tool was dead.

## Investigation

Gemini 3+ signs each function call with a `thoughtSignature` and rejects the next turn unless the client sends it back. Over the OpenAI shape the gateway returns it inside the tool call id: `call_<n>__thought__<standard base64 signature>`.

The bundled Bifrost sidecar (core v1.7.9) converts that response to the Anthropic shape for Claude Code and runs `SanitizeAnthropicToolUseID` (`core/providers/utils/utils.go`). Anthropic ids allow only `[A-Za-z0-9_-]`, and base64 has `+`, `/` and `=`, so the id becomes a 16-char hash plus the safe characters, cut to 64 characters. The signature is gone and nothing can restore it. A manual two-turn `/v1/messages` replay through the sidecar showed exactly a 64-char id and the same 400; removing the thinking block did not help. Bifrost `main` (Dec 2026) still sanitizes the same way.

Bifrost's own Gemini provider keeps the signature: it carries it in the id as base64url (`_ts_`, only safe characters) and in a reasoning item, and restores it on the next request. The gateway also serves the native Gemini API (`/v1beta/models/<model>:generateContent`). With a second copy of the bundled binary and `base_provider_type: "gemini"`, every Gemini model tried (6 models, efforts medium/high/xhigh) finished a real `claude -p` tool session, including a six-turn run with parallel calls, Bash and Write.

## Decision

`apiFormat` gets a third value, `gemini`, mapped to `base_provider_type: "gemini"` in `buildSidecarConfig`. Bifrost's Gemini provider expects the API version in the base URL, so a bare host gets `/v1beta` (Google's own default), and a path the user typed is kept as it is. Like the Anthropic format, it sets `list_models: false`: the gateway tested answers `404` on `/v1beta/models`, and `providerCannotListModels` keeps a missing listing from blocking a launch.

## Alternatives considered

- **Fix the id sanitizer in Bifrost** (re-encode a `__thought__` signature as base64url, as its Databricks provider does). The real bug is there, but dev3 pins a Bifrost release, so users would wait for an upstream merge, a release and a pin bump. The Gemini format works with the binary dev3 already ships.
- **Rewrite ids in dev3 between Claude Code and the sidecar.** It would need a second proxy in the request path for one provider's quirk. Rejected.
