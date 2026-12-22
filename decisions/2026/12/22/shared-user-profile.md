# Shared user profile

Status: design interview in progress. Only the rows under "Decision" are settled; the app does not use a profile yet.

## Context

Every agent starts without knowing the person, so it explains what they already know or assumes terms they do not. The
prototype in `src/bun/prototypes/user-profile/` shows two synthetic agents sharing one local profile.

## Decision

| Question | Settled | Why |
|---|---|---|
| Which problem comes first | Explanations at the wrong level. The knowledge level by topic is the core record | It changes slowly, helps every agent, and re-asks show whether it works |
| When other agents start using a record | At once, without confirmation | Almost no effort for the person, so the profile fills itself |
| How the person learns about a change | A dedicated dev3 notification with a user icon: "Profile updated: databases, expert". A click opens the profile page. No line, button or undo under answers | One signal that works for every agent, terminal ones included; controls under answers are clutter |
| Where the person controls it | A profile page in Settings, mandatory: see every record, change, add and delete them, or turn the profile off | One place to repair a wrong record |
| An agent disagrees with a record the person set | The person's record stays in use; the agent's version waits as a suggestion on the profile page. Records made by agents change at once | Otherwise agents would undo the person's own corrections |
| Which agents use it | All of them, terminal agents and dev3 Agent alike. Follows from the notification, not asked separately | Nothing in the design depends on drawing inside a chat |
| Tasks on someone else's code | May read, never write or suggest | Reviews are heavy reading and benefit most; a leaked level is minor, a planted one is not |
| How an agent gets it | The values at launch are always written into the agent's starting prompt. A separate CLI command, `dev3 user-profile`, reads fresh values and records new ones | Agents forget to ask, so the values must already be there; the command covers changes made later |
| What a level is judged by | Questions about the topic first of all: a basic question or "what does this term mean?" points to a low level. Then command of the terminology and behaviour | Questions show gaps most directly |
| What is not evidence | "Explain it more simply" never lowers a level | The person may be tired or short of time and still know the topic well |
| "Explain it more simply" said to one agent | Only that agent answers more simply. Nothing is written to the profile | The state passes quickly and dev3 cannot tell when |
| What the first version holds | Knowledge levels, plus answer preferences that only the person sets, in Settings | Preferences are cheap and make the page useful from day one; agents do not guess them |
| Default state | On for everyone. The first notification explains what the profile is and where to turn it off | More people see the benefit |
| Ageing | None. A record lives until someone changes or deletes it | Simplest rule |
| Notifications when many records change | One per change, never merged | Full transparency |
| Scale | Three levels. Newcomer: background and terms explained. Working: a normal answer. Expert: only the point | Each level clearly changes the answer |
| Topics | Agents name them, reusing an existing topic when one fits. The person can merge topics in Settings | Fits any profession without a pile of near-duplicates |
| Place in Settings | Its own category, "Profile", with a user icon | It is on for everyone and changes by itself, so it must be easy to find |
| An agent disagrees with another agent's level | It sees the earlier level and its reason, may move it by one step with a new reason, at most once a day per topic | No swinging back and forth, no flood of notifications |
| Form of the preferences | A few ready switches (answer length, comparisons as a table) and a short free-text note. Only the person edits them | The note covers what nobody foresaw |
| How we learn whether it works | Release to the canary channel, on for all its users, and judge by their feedback | Real, heavy use says more than a test set |

### Proposed defaults, not confirmed yet

- Turning the profile off stops reading, writing and notifications at once; the records stay. Erasing is a separate action.
- When the profile outgrows the prompt limit, the preferences and the most recently changed topics go in first.
- Tasks on someone else's code get the levels and switches but not the free-text note, which may hold something private.
- The file is excluded from dev3's hourly state backups, so a deleted record is really gone.
- Streamer mode blurs the profile page and the notification text.

## Risks

- A wrong or injected record can shape other chats before the person notices it. Accepted by the user on 2026-12-22 over
  the recommended confirmation step, so the notification and the profile page are the safety controls.
- A notification can be missed, and Focus Mode suppresses it. The profile page therefore marks changes not seen yet.
- The prototype still implements the confirmation step for every record and differs from this decision.
- A wrong level hides something the person needed. Warnings and the recommendation therefore never depend on the profile
  (`composeAnswer` in the prototype).
- The benefit is unproven: the prototype adapts a fixed answer by hand-written rules, with no model.
- The starting prompt travels on the command line for most agents (`src/shared/agent-command-line-budget.ts`), so the
  profile part needs a hard size limit.
- Anything an agent runs through the CLI is an agent's write. The command must not be able to mark a record as the
  person's own, or the protection of manual records is lost.
- Judging by behaviour is less certain than by explicit statements, and records apply at once, so wrong levels will happen.
  The notification has to say what the level was based on.
- On by default means agents assess people who were not asked, and levels travel to the model provider inside the prompt.
  The first notification must say so. Nothing about the profile goes to telemetry.
- Without ageing the list only grows. When it no longer fits the prompt limit, the starting prompt needs a rule for which
  topics to leave out; `dev3 user-profile` still returns all of them.
- Notifications may come in bursts during the first days.
- Canary feedback shows complaints, not a quiet lack of benefit.

## Alternatives considered

- **Faster decisions first:** part of that comes from a good neutral answer, without any profile.
- **Repeated format requests first:** close to what a global instructions file already does.
- **Re-entry after days away first:** needs memory of tasks, not of the person.
- **Confirm every record first (recommended, not chosen):** nothing spreads unseen, but the person has to visit a queue or
  the profile stays empty.
- **Activate after several agreeing tasks:** filters random mistakes, not one hostile text read by several tasks.
- **Only the person writes records:** safest, but the profile never learns.
- **A line with undo under each adapted answer:** visible in place, but clutter, and impossible in terminal agents.
- **Hide the profile from foreign code too (the prototype's rule):** nothing to leak, but every review ignores the person.
- **Reading on demand only:** always fresh, but agents often forget to look.
- **Telling running agents about every change:** always current, but interrupts them for small things.
- **Explicit statements only (recommended, not chosen):** fewer mistakes, but the profile fills slowly.
- **A shared "low on energy" mark or switch for every agent:** may be worth adding later; not in the first version.
- **Goals and feedback records too (the prototype's set):** more records and notifications, and goals go stale quickly.
- **Off until the person agrees (recommended, not chosen):** no surprise, fewer users.
- **Agent records expire after half a year (recommended, not chosen):** self-cleaning, one more rule to explain.
- **Merge notifications within a few minutes (recommended, not chosen), or a daily summary:** calmer, less direct.
- **Two or five levels:** two leave no middle; agents cannot tell five apart reliably.
- **A fixed topic list, or topics only the person creates:** cannot foresee other professions, or stays empty.
- **A section inside Agents or Accounts:** easy to miss; accounts already means model subscriptions.
- **Last agent wins, or two tasks must agree:** the level jumps, or rare topics hardly ever update.
- **A blind comparison before release (recommended, not chosen):** would test the benefit itself; the user prefers real use.
