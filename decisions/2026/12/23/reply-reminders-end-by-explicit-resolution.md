# A reply reminder ends only when its own final reply is delivered

## Context
`dev3 message --remind-me-in` used to end on any message back. An agent that answered "working on it" and then went quiet switched its sender's reminder off, and one message ended every reminder of that pair at once. Changes `decisions/2026/12/22/reply-reminders-live-on-the-sender.md`; storage, claiming at typing time and the private note stay as described there.

## Investigation
- The app cannot tell a result from an acknowledgement by text, order or sender without guessing.
- "Accepted" is not "delivered": a terminal message waits in memory for a quiet pane, a Claude message in Claude's own queue. Both can be lost.
- With two reply commands the longest pointer envelope reached 1 114 bytes, past one terminal read (`AGENT_MESSAGE_SPILL_THRESHOLD_BYTES`, 1 000).

## Decision
- **The id is the reminder's record id**, a UUID chosen before the send. The envelope prints it in a second ready command, `<final-reply-with>` with `--resolve <id>`, beside the ordinary `<reply-with>`. For a coordinator that command already says `--remind-me-in never`, so an answer starts no timer of its own. `--resolve` does not satisfy the coordinator's required choice.
- **The id alone proves nothing.** `resolveReminder` checks that exactly one pending reminder of the addressed task has it, that the sender is provably the agent that got the request (same process, its resumed conversation, or the same chat), and that the message goes to the agent that set it.
- **Nobody inherits a request.** The old fallback to the task's main agent is gone: a missing addressee says nothing about who took over. The reminder then fires, or its sender cancels it.
- **It ends on delivery.** Held or queued, the reply is only noted (`resolvingMessageIds`), and the hold's `landed` callback or Claude's receipt ends the reminder.
- **A reply on its way does not hold the deadline back**, because it may never land. The reminder then goes out once and the late reply is still delivered.
- **The message always goes through.** When the reminder stays, the CLI says why on stderr and in `--json` (`resolution`), with exit 0: a failure code would make the agent send its report twice.
- **To fit one read**, a pointer with both commands leaves the sender's title out, and the pointer's first line is shorter.
- **Expired reminders are grouped by five-minute marks of the clock (:00, :05, … :55).** A deadline is stored exactly and only its delivery is rounded up (`replyReminderDeliveryTime`), so nothing comes early and no shift builds up. The CLI prints both times. Everything overdue for one agent goes out in one text: ten timers are one wake-up, and so are hours of sleep. The scheduler's ticks now fall on :00 and :30; other messages keep their own times.
- **A digest is claimed whole or not at all.** If a line was resolved or cancelled while the text waited for a quiet pane, that text withdraws and a fresh one is held for the rest. If more reminders expire meanwhile, a new digest replaces the waiting one. Digests are kept per proven agent, so a private note never lands in another agent's text.

## Risks
- A digest rewritten during the hold waits for one more quiet spell (about 15 s).
- If a tick still runs at the mark, the digest goes out with the next one, 30 s later.
- On Windows no terminal agent can be proven, so `--resolve` from one ends nothing. A dev3 conversation can be proven there.
- The same holds when another dev3 process owns the recipient's native pane: it takes the text but reports no landing.
- A restart loses a message held in memory, as before. Its reminder stays and fires.
- A crash after a digest is claimed and before it is typed loses that digest for good: a claimed digest is never sent twice. A crash between its text and Enter leaves it typed but not submitted.
- A dev3 Agent chat has the same gap between the claim and its inbox file. Once filed, the digest survives any crash.
- A planned restart (`restart-gate.ts`) waits for a turn being typed and a digest being handed over; once it is under way no digest is claimed, so the next start sends it, or the next tick when the update fails. Text that still waits for a quiet pane holds nothing. An ordinary quit, a signal and a crash do not wait.
- A crash while a final reply is typed keeps the reminder even if the reply got through, so it may fire once too often. `reply-reminders-restart.test.ts` kills a real process at each of these steps.
- An agent can still send `--resolve` too early. Only the prompts prevent that.
- An older dev3 on the same data ends reminders on any message back. An older app under a newer CLI ignores `--resolve`, and the CLI says so.
- Reminders stored before this change have no printed command: they fire or are cancelled. An old `answeredBy` mark is ignored.

## Alternatives considered
- **Guess from the text or the newest message.** Wrong in both directions, silently.
- **End it when the reply is accepted.** A lost report would also lose the reminder.
- **Let the deadline wait for a queued reply.** A stuck queue would mute it for good.
- **A sliding window from the first expired timer.** Its end depends on which timer came first, and it needs state of its own.
- **Change the text inside the hold at release.** Saves the extra quiet spell, but the hold has already sized and possibly stored that text as a file.
- **Refuse the message when the id does not match.** It would drop a real report because its reminder had fired.
