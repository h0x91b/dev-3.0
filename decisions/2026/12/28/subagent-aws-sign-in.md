# Keep a subagent waiting for its own AWS sign-in

## Context

A Bedrock subagent can use a different account from the chat that started it. Restart on its failed card asks the parent to act again, which is not the same as reauthenticating the child.

## Decision

A child stopped at a provider request with no running or held tools waits on its own route. It holds no worker slot or restart lease; the running record keeps the wait across a restart. It joins the existing AWS sign-in for its SSO session independently of the parent and siblings, and only a successful sign-in puts it back in line.

The child verifies its worktree and session before it continues. With a saved failed request it goes on from that request, preserving finished tool results; it sends the original prompt only if it was never stored and no tool ran. A child that already ended can sign in manually but never has its result replayed.

## Alternatives considered

Deliver the failure and have the parent restart the child after login. That wakes the parent before login and can race with the parent doing the work itself. Keeping the child waiting produces one result, delivered the usual way after it finishes.
