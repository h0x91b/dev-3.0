# Wait before restarting when a chat switches accounts

## Context

A restartable command runs on the account of its turn. The chat can select another account while that command is still running.

## Investigation

With two synthetic accounts, switching after launch left both the restart list and the gate empty. Recovery correctly refused a ticket bound to another account.

## Decision

After saving the choice, `HarnessConversations` tells `CommandDesk` to update the chat selection for running and detaching commands, and remembers it for later calls of the same turn. A mismatch with the original replay binding puts the command back in the ordinary list and immediately recalculates restart leases. No ticket is issued on mismatch; the boot checks still apply independently.

## Risks

This tracks choices made through the owning host, not edits to files by another process. Switching back to the original account restores the exemption, not a guarantee of recovery.

## Alternatives considered

Checking only when the dialog opens misses automatic and CLI restarts. Rebinding a command would authorize execution on an account that did not launch it.
