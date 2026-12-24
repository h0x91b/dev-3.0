# Agents rate the user first, and the answer shows it

Extends `decisions/2026/12/22/shared-user-profile.md` and builds on `decisions/2026/12/24/profile-level-label-under-answers.md`.
The user chose this on 2026-12-24 from mock-ups of three ways to fill an empty profile.

## Context

The profile was meant to fill itself and did not. Two days after release every record on the user's machine came from one
chat where he had stated his levels. The empty block told an agent how to record but set no goal, the per-call reminder was
left out while the profile was empty, and a first try without `--new` was refused.

## Decision

- **Below five topics agents rate the person themselves** (`RATED_TOPICS_TARGET`, `needsTopics`). `SECTION_RATING` replaces
  the recording paragraph of the block, for every agent on the user's own code, an empty profile included. One message of
  substance is enough; unsure means `working`; never `expert` from one message. Bare commands, other agents' texts and
  "explain it more simply" are no evidence. From five on the old paragraph is back. Five starts the search, it is not a quota.
- **The meter carries it too** (`PROFILE_RATE_REMINDER`) in dev3 Agent chats, so it is present on every call while the
  profile is thin. About 30 tokens per call.
- **No `--new` below five:** the whole list is in the prompt, so a second look at it adds nothing.
- **A record made in a dev3 Agent turn shows under that turn's answer, not as a notification.** The CLI call proves its chat
  (`callingRun`), a `level-guess` ledger record ties the topic id to the run, and `AnswerTopics.tsx` shows the scale open
  with the level chosen, the reason, and Remove. This holds above five too: one place per record. The first record ever
  also explains the profile there. Terminal agents, and chats with the labels off, still notify.
- **A removed topic stays removed** (`removed` in the profile file). It holds a 32-bit mark per name, not the name: a
  deleted record is really gone. Removing keeps the topic's place among the five, so it never restarts the search. The
  person can add it again; erasing the profile clears the marks. This replaces "A deleted topic is not blocked".

## Risks

- **No real model was asked**, by the user's choice. Whether models follow the paragraph, and how often a first guess is
  wrong, will show in use.
- "Never expert from one message" is only an instruction. The host cannot tell what a level was based on.
- A mark cannot recognise a synonym or another language ("DB" after "Databases"). The refusal asks the agent not to try.
- An older dev3 that edits the profile drops the marks, as it drops every field it does not know.
- In streamer mode the first explanation waits until the mode is off.
- Five is a guess. To judge it: after two weeks look at Settings → Profile on a few canary machines. Not five within a week
  means the instruction does not work. A quarter corrected or removed means the evidence is too loose. People adding topics
  by hand after five means the number is too low. No telemetry.

## Alternatives considered

- **A first-run card with a list of topics:** fast and exact, but it asks before it has shown any use. Dropped by the user.
- **An empty question under the answer ("Backend: your level?"):** the agent should offer a value, not ask for one.
- **A reminder after N messages on a topic:** dev3 cannot tell topics apart without a classifier, and in most chats a
  person writes only a few messages.
- **Storing removed names, or listing them in the prompt:** keeps and sends out what the person deleted.
