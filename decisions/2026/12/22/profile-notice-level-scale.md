# The profile notification shows a level scale

## Context

The first version was one paragraph with a blue user icon: "Profile updated: databases, Intermediate. Based on: …".
The user could not tell what was assigned, by whom, or why it mattered.

## Decision

The user picked one of six rendered layouts. The card says that an agent made an estimate, names the topic on its own
line, marks the level on a Newcomer–Intermediate–Expert scale, then says what changes in new chats and why. A changed
level has its own title and marks the previous step. `UserProfileNoticeContent.tsx` draws it through the toast's
`content` field, which replaces only the visible text; the plain sentence stays the card's spoken name.

- The notice carries the task's number, title and project, because the renderer knows only the open board's tasks.
- The colour is `--profile`, a cyan-teal. Violet already means a message between agents, and green and blue mean success and information.
- The whole card is still the one click target. "Correct or turn off in your profile" is a visible label for it, not a second control.
- An ordinary notice stays 15 seconds instead of 10, since it holds more text. The first one still waits for the user.

## Risks

The first notice is tall, and on a short window the stack scrolls. "New chats" is slightly cautious: a dev3 Agent
chat reads the profile on every turn, while a running terminal agent keeps what it started with.

## Alternatives considered

A header with a fact table, a conversational sentence, a cause-and-effect timeline, a side panel with the level, and a
compact light card. In all of them "Intermediate" stood alone, without the levels that give it meaning.
