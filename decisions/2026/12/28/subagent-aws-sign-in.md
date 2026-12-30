# Keep a subagent waiting for its own AWS sign-in

## Context

A Bedrock subagent can use a different account from the chat that started it. Restart on its failed card asks the parent to act again, which is not the same as reauthenticating the child.

## Decision

A child stopped at a provider request with no running or held tools waits on its own route. It holds no worker slot or restart lease; the running record keeps the wait across a restart. It joins the existing AWS sign-in for its SSO session independently of the parent and siblings, and only a successful sign-in puts it back in line.

The child verifies its worktree and session before it continues. With a saved failed request it goes on from that request, preserving finished tool results; it sends the original prompt only if it was never stored and no tool ran. A child that already ended can sign in manually but never has its result replayed. Its card then says that the sign-in worked and that Restart is next, after any sign-in to its SSO session since it ended, until a chat or a waiting subagent finds that session expired again. A subagent that ends on it without waiting does not withdraw it: Restart then leads to a new sign-in. It never counts as waiting, so it holds no later sign-in open.

The card moves to Has Questions with its own reason, as for a chat. The parent is not woken, but a sibling's result names the child as waiting, not at work. The child's background commands go on beside the wait and end with the child.

A sign-in opens by itself again only once the child called a tool since the last one. It ends when a subagent is stopped and nothing else is on record as waiting for it. A child whose request left before a sibling's sign-in succeeded goes on with that sign-in, within a minute, instead of opening a second page. A sign-in that succeeded is on record before the child is back at work, so a restart in between does not ask again.

## Risks

If the failed request is not in the child's session, dev3 cannot prove what ran: the child ends as interrupted instead of going on. A child that ended before this change can sign in from its card, but its parent has to go on with it. dev3 forgets that confirmation when it restarts: the card then offers the sign-in again, which does no harm.

## Alternatives considered

Deliver the failure and have the parent restart the child after login. That wakes the parent before login and can race with the parent doing the work itself. Keeping the child waiting produces one result, delivered the usual way after it finishes.
