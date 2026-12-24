# Profile level label under dev3 Agent answers

Supersedes "No line, button or undo under answers" in `decisions/2026/12/22/shared-user-profile.md`. The user chose this
on 2026-12-24 from three mock-ups.

## Context

A wrong level shows itself in an answer that is too simple or too complex, but it could only be corrected in Settings.
In a blind test the user preferred today's profile wording, and raising a level to expert changed almost nothing with it.

## Decision

- **What shows:** a label on the turn line of an answer: its main topic and level, `+1` or `+2` for more. It rests on the
  last answer and appears on hover or focus on older ones. A click opens a card with the whole scale and an Undo per
  topic, one shared "only this answer" part (Rewrite simpler, Rewrite deeper), a switch to hide the labels and a link to
  the profile (`src/mainview/harness/AnswerTopics.tsx`). It is hidden in streamer mode, and Settings → Profile has the switch.
- **Which level:** an older answer's label says the level it was written for; the last one's says the level in force.
  Choosing the level the answer already has says so. Choosing the level from before a change is an Undo.
- **Where the topics come from:** the agent ends an explanation with `<!-- dev3-topics: Backend, SQL -->`
  (`src/shared/harness-answer-topics.ts`), up to three, main one first. The rule is about 230 characters inside the
  profile block's 2100 cap, in dev3 Agent chats only: a terminal would print the line. The rest of the block is unchanged.
- **The line is cut on the host, at the source:** `blocksOf` in `transcript.ts` (view, copy, search, peek, handoff, history),
  `TopicLineFilter` in the delta stream, the turn's `lastText`, discussion answers, context listings and
  `dev3 conversations search`. No renderer code knows the format. A line quoted as code stays.
- **Only known topics count:** the host resolves the names against the profile the turn started with and stores
  `{ id, level }` in `run-end.topics`. Names are not stored there, so an erased profile leaves none in the ledger. `level` is
  optional, so a topic without one can be shown later. Below 600 characters an answer gets no label.
- **A change does two things** (`setAnswerLevel`, renderer only): it writes the profile, then a `level-set` ledger record.
  The next message of the user carries one direct instruction about the changed topics (`level-notes.ts`), beside a run's
  opening message or right before a steer. It is told once, again if the message never reached the model, and never when
  it was undone first. An Undo after the agent heard it is told too.
- **Undo** is `restoreTopic`: the whole earlier record comes back, who set it and why included. It is refused if the topic
  changed since.
- **Rewrite** sends a visible message as the user, on their click only, and is unavailable while a turn runs.

## Risks

- **Not tested with a real model:** whether models write the line reliably, and whether the instruction changes the answer.
  A missing line only means no label.
- The 600-character threshold is a guess.
- The session file keeps the line and the instruction, as it keeps everything else the agent said or was given, so topic
  names outlive an erased profile there.
- A compaction summary is written by a model that saw the lines. It could mention one; nothing shows that text.
- An older dev3 that opens the same chat shows the line as text. Its next profile edit also drops the switch, so labels
  come back on.
- A steer the user takes back keeps its instruction waiting until the run ends.

## Alternatives considered

- **One-click "Too simple" / "Too complex" (recommended, not chosen):** one press less, but no view of the scale.
- **An always-visible row under each answer:** a line of noise per answer.
- **A tool call or a small classifier for the topics:** an extra model call per answer.
- **Matching topic names in the text:** topics are broad and rarely named in the answer.
- **Hiding the line in the renderer:** every new reader of the text would have to remember it.
- **Rewriting the profile wording so that expert has more effect:** the user prefers today's.
