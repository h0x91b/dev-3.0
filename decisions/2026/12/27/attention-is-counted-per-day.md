# How agents spend the user's attention is counted per day

## Context

Decisions about questions and coordinators were drawn from one user's own habits. We need a baseline from all installs before the way agents ask is redesigned: how much they ask, how long questions wait, how they end, and whether people talk to coordinators or to single tasks.

## Decision

- **Host counters, one report a day.** `src/bun/attention-counts.ts` appends to `~/.dev3.0/attention-counts/<day>.jsonl`. After the day ends, a window takes it over RPC and sends `attention_day` and one `attention_questions_day` event per source and question priority that had any, to PostHog, dated to noon of that day.
- **A coordinator's own decisions** are two more counters on `attention_day`: how many it reported, and how many the user asked to undo. Never what they were about. The four autonomy switches of all boards go with it as booleans, as they are when the day is sent. A board with its own switches is not told apart.
- **Fixed words only.** The report is built from the lists in `src/shared/attention-report.ts`, so an unknown key in a file goes nowhere. Every number is a bucket or a share band before it leaves the host. The version sent is the build that counted.
- **Sent at most once.** Whoever deletes the day's file reports it. A sender that dies loses the day; a repeated day would be worse.
- **Opt-out.** Nothing is counted while telemetry is off, and days kept from before are deleted. `telemetryEnabled()` is asked before the take and before each event.
- **PostHog, not GA4.** GA4 shows a custom parameter only after someone registers it, and allows 25 per event.
- **A message** is one the user sent to an agent, a dev3 button that writes for him included. A task's first description and an edit of a sent message are not counted. A terminal counts only what the prompt hook proves to be the user's.
- **Talk about a passage of a reply** is counted by where it was written: `discussions_started` beside the text, `chat_comments` sent to the chat. Follow-ups are not, a repeated send neither. It is the baseline for the menu that offers both.

## Risks

- Buckets give shares and medians, not exact totals.
- A task finished with an open question, reopened and finished again counts that question twice.
- A browser that blocks PostHog may take a day and lose it.

## Alternatives considered

- **One event per question and message**: tens to hundreds a day per active install, timestamps that draw a person's day, and bucketing of "open at once" still needed on the host.
- **Reading the conversation ledgers once a day**: no new file, but it parses every chat, and finished or deleted tasks make it incomplete.
- **More user properties at launch**: they describe the install, not a day, and an app left open for a week sends them once.
