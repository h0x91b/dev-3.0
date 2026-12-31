# Let other permission hooks finish without waiting for chat

## Context

A single Claude permission hook could answer a visible menu. That experiment missed the case where another handler had already decided and dev3 kept the prompt open for up to a day.

## Investigation

In disposable homes with a local model, Claude Code 2.1.358 and Codex 0.177.1 waited for **all** synchronous handlers. With synthetic allow and deny handlers in both registration orders, Claude took the first answer to arrive, including an allow followed by a denial. The same happened with a fast chat click through dev3 1.70.0. Codex always denied, consistent with `resolve_permission_request_decision` in `codex-rs/hooks/src/events/permission_request.rs` at `rust-v0.177.1`.

## Decision

The CLI checks for competing handlers before registering a wait. Claude checks user, project, local, policy, launch and plugin sources; Codex asks its own app-server for `hooks/list` and checks launch overrides separately. Another handler or an uncertain inventory defaults to a short notification, not a wait. Only an explicit Codex opt-in can turn that into a wait. The host shows a terminal-only explanation on request while the prompt ledger still reports that prompt; it has no reply channel.

## Risks

Even a logging-only hook or a matcher for a different tool counts. The files may change after the agent loaded them, a CLI can add new sources, and the Codex inventory starts a short-lived process. Recheck precedence on CLI changes; the Codex option depends on denial winning, not on arrival order.

## Alternatives considered

Waiting only while a chat exists still blocks automatic decisions. Delaying a Claude approval by a handler's timeout cannot prove that handler has started or finished. No approval is sent from chat in that case.
