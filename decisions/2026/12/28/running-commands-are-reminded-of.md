# dev3 Agent is reminded of its background commands every 10 minutes

## Context
The end of a background command wakes the agent that started it. One that hangs has no end, so the agent waited for ever, and the card said that it worked. The user asked for a reminder every 10 minutes for as long as a command runs.

## Decision
- **One timer per chat** in `CommandDesk` (`planReminder`), a step after its oldest command's start or after the last reminder. One reminder names all of the chat's running commands, so several never cost several turns.
- **Services are left out**, but only those the agent named. One that dev3 itself let go of after 30 silent minutes ([background-work-holds-the-card](../26/background-work-holds-the-card.md)) is the likely hang, so it goes on being named until the agent stops it or says `service: true`.
- **It is a notice** like a subagent's wait for the user: into the running turn at its next step, or as the turn that wakes an idle chat. After the user's Stop or a failed run it wakes nobody. A newer one takes back the one the agent has not read.
- **A look at each process comes first.** Its thread says when it last printed, or that it is over. A process that is gone, or a zombie whose exit Bun never reported (it still takes signals, so `ps` is asked), is ended on record as gone with an unknown exit code, and no reminder names it.
- **In memory only.** A restart ends the commands with it and tells their end. A reminder left in the inbox by an earlier dev3 is swept, and a planned resume skips it.
- **The card does not move.** The turn's changes carry `reminder`: it never moves a card into Agent is Working, and leaves one that stood elsewhere, unless the turn fails or asks. Anything else that reaches the turn makes it an ordinary one.

## Risks
- Each reminder of an idle chat is a request with its whole context, read from the cache: Anthropic keeps it for an hour, another provider may keep it for less.
- A server without `service: true` is named every 10 minutes until the agent marks it. The reminder says how.

## Alternatives considered
- **Only a silent command:** many hangs go on printing, and `… | tail` is silent while it works.
- **A time limit for every command:** ends work that is only slow.
