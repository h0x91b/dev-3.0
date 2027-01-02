Partially superseded on 2026-12-31 by `decisions/2026/12/31/account-switch-restart-waits.md`: a wait bound to another account holds a restart like an ordinary command.

# Restart a wait, not what it waits for

## Context

A GitHub build keeps running when its local watcher dies. Asking the user to wait for the watcher protects nothing. A command that starts the build and then watches it is different: repeating it could spend money twice.

## Decision

`bash` offers one static opt-in, `restartable`, only alongside `background`. `CommandDesk` takes no restart lease for that or an explicit service, and names neither. A service wins over the mark: servers may collide on ports. Silence alone still cannot prove that a command is a service.

Only a clean quit issues a private, single-use ticket for a known, still live command in Never Ask on own code. A project can hold its own ledger, so a ledger entry alone cannot authorize execution. The ticket name binds the exact existing command and deadline to the chat, run and host instance. Its contents identify the account, shell and folder, never the environment. The host rebuilds that from current sources.

Under the chat lock the next host consumes the ticket before spawning, checks the live task and binding, and records a new owner for the same handle. The bounded log continues across a separator and the original deadline includes downtime. Only the end goes to the agent.

## Risks

A crash, including a kill during takeover, can lose a wait. Without a committed handoff the usual interruption notice is safer than guessing. Refuse changed permissions, foreign code, moved or replaced folders, missing accounts and commands longer than the ledger's copy. Credentials and session-specific variables refresh rather than freezing their old values.

## Alternatives considered

Keeping a daemon alive would change process ownership and cleanup. Inferring safety from shell text would silently opt in commands the agent never meant to repeat.
