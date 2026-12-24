# Shared user profile

Extended on 2026-12-22 by `decisions/2026/12/22/superseded-system-text-leaves-the-request.md`: once the profile is off or erased, no later dev3 Agent request carries an older version of it, inside a running turn too.

"No line, button or undo under answers" is superseded on 2026-12-24 by `decisions/2026/12/24/profile-level-label-under-answers.md`: the user chose a quiet label with a card under dev3 Agent answers. Terminal agents still have none.

Status: agreed with the user and implemented on 2026-12-22.

Extended on 2026-12-24 by `decisions/2026/12/24/agents-rate-the-user-first.md`: below five topics agents rate from any substantive message and need no `--new`, a dev3 Agent record shows under its answer instead of a notification, and a deleted topic no longer comes back.

The notification's look and wording are superseded on 2026-12-22 by `decisions/2026/12/22/profile-notice-level-scale.md`: a level scale in its own colour replaces the one-sentence text with a user icon.

## Context

Every agent starts without knowing the person, so it explains what they already know or assumes terms they do not. A
throwaway prototype with two synthetic agents came first; it was removed when this version landed.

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

### Confirmed defaults

- Turning the profile off stops reading, writing and notifications at once; the records stay. Erasing is a separate action.
- When the profile outgrows the prompt limit, the preferences and the most recently changed topics go in first.
- Tasks on someone else's code get the levels and switches but not the free-text note, which may hold something private.
- The file is excluded from dev3's hourly state backups, so a deleted record is really gone.
- Streamer mode blurs the profile page, its dialogs, the open merge menu and the notification text.

### Where it lives

- Rules: `src/shared/user-profile.ts`. An agent has one write, `applyAgentLevel`; the person's edits go through
  `applyProfileEdit`, which only the page's RPC (`src/bun/rpc-handlers/user-profile.ts`) calls.
- Storage: `~/.dev3.0/user-profile.json` through `src/bun/user-profile-store.ts`.
- Reaching agents: `resolveAgentCommandDetails` (`src/bun/agents.ts`), the agy and Copilot session hooks, and
  `src/bun/harness-turn-context.ts` for dev3 Agent. The per-agent table is in `agent-support-matrix.md`.
- CLI: `dev3 user-profile`, `dev3 user-profile set`; exit codes 60 (someone else's code) and 61 (refused by a rule).
- Interface: `UserProfileSettingsSection.tsx`, `src/mainview/user-profile-toast.tsx`.

### Settled while building

- A new topic needs `--new`. Without it the command answers with the known topics, so agents reuse them.
- The block in the prompt is capped at 2100 characters: 1600 at first, raised by about what the check below takes, so topics keep their room. On Windows it is dropped when the command line would not fit,
  because an agent that starts without the profile beats one that does not start.
- Reasons written by agents never enter another agent's prompt. The CLI shows them, labelled as notes, and not to a task
  on someone else's code: they describe chats about other work.
- The launch log leaves the profile out of the command it records (`commandWithoutProfile`), so the note cannot outlive
  erasing there. Agents' own conversation histories do keep what they were given.
- Double quotes in the note become single ones in the prompt. Windows PowerShell 5.1 splits an argument with an odd number
  of double quotes, so a note like `24" screen` would have broken every launch that takes the block on the command line.
- Answering a suggestion names the level on screen. If an agent replaced it meanwhile, the answer is refused.
- The interface calls `working` "Intermediate": the user did not understand the literal "working".
- Claude, omp and pi read the profile from a separate prompt file. Erasing, deleting a topic, changing preferences or
  turning the profile off also removes the block from those files.
- A deleted topic was not blocked at first. Superseded on 2026-12-24: agents cannot add it again.
- A suggestion against a level the person set makes no notification; it waits on the page.
- A silenced project drops the notification, and Focus Mode queues it. The page marks such changes as new either way.
- Notifications about the profile are not written to the notification log, so erasing leaves no copy there.

### Checked before every reply (added 2026-12-22)

- The block tells the agent to check every reply against the profile before sending it (`SECTION_CHECK`). Levels set depth
  and terms, preferences set structure and format. The user's explicit instructions beat the profile, the profile beats
  general style and format rules, and the reply style decides the rest. It is one text for every agent, and it is left out
  while nothing is recorded.
- In a dev3 Agent chat the chart rules of Balanced and Rich arrive after the system prompt and pull the other way, so the
  meter line of every model call ends with a one-clause reminder beside the style's (`profileReminder`). It names no
  profile data: the values live only in the system prompt, read fresh each turn. It is pinned with the style reminder, so
  no sent line changes, and it adds about 25 tokens to each line.
- Once the profile is off or empty, a chat that was told to check it is told to ignore it instead. A model that takes
  system updates in place still has the old block above, and removing it would break the prompt cache.
- Terminal agents get no reminder during a chat: dev3 has no per-call channel there, and a CLI call per reply costs too much.
  A dev3 Agent turn that is already running keeps the profile it started with.
- Tests show what each request carries, not how well a model obeys it. No real model was asked.

## Risks

- A wrong or injected record can shape other chats before the person notices it. Accepted by the user on 2026-12-22 over
  the recommended confirmation step, so the notification and the profile page are the safety controls.
- A notification can be missed, Focus Mode holds it back and a silenced project drops it. The profile page therefore marks changes not seen yet.
- A wrong level hides something the person needed. Warnings and the recommendation therefore never depend on the profile;
  the block in the prompt says so, but only the model can keep to it.
- The benefit is unproven: no real model has been tested with the profile yet.
- The starting prompt travels on the command line for most agents (`src/shared/agent-command-line-budget.ts`), so the
  profile part has a hard size limit.
- Anything an agent runs through the CLI is an agent's write. The command cannot mark a record as the
  person's own. An agent that edits the file directly still could: it runs as the same OS user.
- Which task calls the CLI is taken from its folder or environment, as for every dev3 command. An agent on someone else's
  code that pretends to be another task gets that task's rights.
- An agent can sidestep a level the person set by adding a similar topic under another name. It is announced like any
  other new topic, and the person can merge the two.
- Judging by behaviour is less certain than by explicit statements, and records apply at once, so wrong levels will happen.
  The notification has to say what the level was based on.
- On by default means agents assess people who were not asked, and levels travel to the model provider inside the prompt.
  The first notification must say so. Nothing about the profile goes to telemetry.
- Without ageing the list only grows. Past the prompt limit the oldest changes are left out; `dev3 user-profile`
  still returns all of them.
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
