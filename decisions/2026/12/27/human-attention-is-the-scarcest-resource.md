# Human attention is the scarcest resource: question priority and coordinator autonomy

Status on 2026-12-27: the direction is decided. **Built: question priority, and the list of what a coordinator decided itself**, and the switches that say how much it may decide (see below). A child's question goes to the coordinator first (`decisions/2026/12/27/a-childs-question-goes-to-its-coordinator.md`). "Ask me next time" is not built. Each part is marked **Decided** or **Proposed**. When a part ships, mark it here and point its entry point to this record in one line.

## Context

dev3 runs many agents for one person, who is often tired and short of time. In one coordinator chat of one user, 159 question cards carried 238 decisions. Half of the answers that could be matched came within 1.3 minutes; 14 waited more than an hour. That is one person's chat, not a measurement of all users.

Two gains follow: order the questions, so that limited time goes to the serious ones, and ask fewer of them. The second is larger, and it must not cost the person control.

## Decided

| Question | Settled | Why |
|---|---|---|
| Who holds the question queue | The coordinator. A task with a coordinator above it asks the coordinator, and only what the coordinator cannot or may not settle reaches the person. A task the person leads, or one without a coordinator, asks them directly, as today | One place to answer, and somebody who can merge, answer or withdraw a question before it costs attention |
| How questions are ranked | Each question has a priority, P0 to P4, the scale and look of task priorities. P0 is the most serious, P3 is the ordinary question and the default, P4 is minor | People already read this scale. A question's priority is its own: an urgent task can ask a trivial question |
| Order | Highest priority first, then the older question first | The person comes back from a break fresh and should spend that on serious decisions. Lighter ones follow as they tire, and the quick ones are left for the end. With time for three of five, they answer the right three |
| How the queue looks | The existing question cards and sheets stay as they are, plus the priority. The limits stay too: 8 items on a sheet, 6 options | They already work |
| What goes on one sheet | One topic, and only decisions that can each be answered on their own. The sheet takes the priority of its most serious item, so a P1 is never hidden among P4s. A P0 is always one question on its own card | A mixed sheet hides the serious item, and a long one is answered tired |
| A question that makes sense only after another | The agent asks it after the answer | The person never reads a question that the first answer makes pointless |
| Whether the coordinator may settle things itself | Yes, and it reports each one in a short "decided for you" list with the reason | A decision nobody can see is lost control, not saved attention |
| How much it may settle | A setting of the person, the **coordinator's autonomy**: global, with an override for one board. On by default, visible where they work, easy to turn down until every decision is theirs | People differ, and so do projects: a less important one can run almost alone |
| What moves the autonomy | Only the person's explicit choice. No learning from past answers and no drift | Nine agreements in a row do not predict the tenth, and the tenth may be the important one. The cost of a wrong guess is not symmetric |
| What silence means | Never consent, at any level. An absent or overloaded person gives the agent no more rights. The coordinator may merge similar questions, withdraw stale ones and hold back minor ones | Otherwise the least attentive moment would bring the largest decisions |
| Link between the two | None. What the coordinator may settle depends on the kind of matter and on undoing it, never on a priority | The priority is the agent's word, so it is not enough to skip the person |

Rules that already exist and stay: a recommended option is marked, never picked; a dismissal or a timeout is never permission; the agent records an answer given in chat only by a literal quote (`decisions/2026/12/22/ask-user-async-by-default.md`, `decisions/2026/12/24/coordinator-topics.md`).

## Built: question priority

- **`ask_user` takes `priority` and `waits`** (`src/bun/harness/ask-user.ts`; the levels are defined in the tool text, and only there). Without a priority a question is P3. P0 to P2 need `waits`, one line the person reads: what waits for the answer, or what is expensive to undo. Without it the question is refused, so a level has to be argued. A P0 on a sheet is refused too.
- **The definitions were tried on real questions before they shipped.** 146 past questions of one user were labelled with the first wording: 61% of the coordinator's became P2, because nearly every question parks some task. The shipped wording says that finished work waiting for a yes, a planned pause and a design discussion are P3. A second agent, given only the tool text, then labelled 60 of them: none P0, 1 P1, 4 P2, 50 P3, 5 P4.
- **Order:** `questionOrder` (`src/shared/question-order.ts`), applied by the host, so the bar above the composer, the Session panel and Topics agree.
- **Nothing moves under the pointer** (`useSteadyOrder`): what arrives while it rests on the list goes to the end. The question in front stays until it is answered, or until the person comes back to the window with neither pointer nor focus in the bar; then the first in order is in front.
- **Telemetry** counts by the priority the agent gave (`src/shared/attention-report.ts`).

## Built: "Decided for you"

**Superseded in part on 2026-12-29** by `decisions/2026/12/29/while-you-were-away.md`: the decisions stand in "While you were away" with other news, and opening it clears them, not "Seen".

- **`report_decision`** (`src/bun/harness/decision-tool.ts`), for a coordinator's primary dev3 Agent chat only. It stores a full question: the options, what the asking task advised, what was taken, why, when, and which task asked, with the title it had then.
- **The history is kept.** `decision-made` records are read from the whole ledger, so they outlive a restarted conversation, a compaction and the task they were about. "Seen" clears the list; the Session panel keeps every entry, and each opens to the options not taken.
- **Placed by the maintainer: the last tab of the question bar.** It never opens by itself, also not after the last question is answered. With no question open it is one small closed chip. It raises no badge and no notification, and leaves the card where it is.
- **"Ask to undo" sends the person's own message** and marks the entry as asked, not as undone: dev3 cannot revert the work, and the agent says in the chat what it could.
- **A question the person was shown is refused** (`askedBefore`): the same words, open, withdrawn or answered. Rephrased, it gets through; only the tool text forbids that.
- **It is never a grant.** The tool result tells the coordinator to pass it on as its own decision.
- **Each entry keeps its kinds and the switches that were on then**, and whether they were the board's own.

## Built: the autonomy switches

- **Four switches instead of levels, by the maintainer's choice.** A row of levels was only a staircase over independent questions, and somebody may not care about one kind and care about another. Details (names, structure, tests) and course of work (order, splitting, leftovers) are on by default. Look and behaviour are off. None on means every decision is the person's. A matter of two kinds needs both.
- **Always the person's, whatever is switched on:** money, deleting data, releases, somebody else's pull request, security and access, a task's priority or type, anything hard to undo. The switches grant no push, merge or publication.
- **Where:** behind one row of the menu of the model button by the message field, as Subagents are, only in a coordinator's primary dev3 Agent chat, and as a table in Settings → Agents. A board follows all boards, or has its own four.
- **Stored in `coordinator-autonomy.json`** (`src/bun/harness/autonomy-store.ts`), not in `settings.json`: an older dev3 drops keys it does not know there, and a lost "off" would come back as the default "on". A damaged file gives the coordinator nothing. A repository cannot set it, and no CLI command or tool writes it. An agent with a shell could still edit the file, as it could any file of the user.
- **Enforced twice.** The coordinator's system text names what is on for its board (`autonomyRules`), also beside a brief the user wrote. `report_decision` names the kinds, and dev3 refuses one that is off at that moment.
- **The kinds were tried once.** A model given only the definitions labelled 25 made-up decisions: it was sure of 23, all as intended, and in the one real doubt it chose to ask.
- **Telemetry** has the four switches and the two counts, on `attention_day` (`src/shared/attention-report.ts`).
- **Terminal coordinators are unchanged.** They get neither the switches nor the list.

## Proposed, not confirmed

- **"Ask me next time"** on a "Decided for you" entry records an explicit rule the person can see and remove. Such a rule can only make the coordinator ask more, never less.
- **"Accept the recommendations"** on a sheet: one press takes every recommended answer the person has seen. Risky items and items the agent is unsure about are excluded, stand first and are answered by hand.

## One system with the profile and the response style

Four things decide how much attention an agent takes, each owned by the person and none by the agent:

| Part | Answers |
|---|---|
| User profile (`decisions/2026/12/22/shared-user-profile.md`) | How much to explain. Agents may guess a level, visibly; it never changes facts, warnings or permissions |
| Response style (`decisions/2026/12/20/harness-response-style-as-conversation-message.md`) | What form an answer takes |
| Question priority | What to look at first |
| Coordinator autonomy | What not to ask at all |

The profile may learn because a wrong guess costs one badly worded answer. The autonomy may not, because a wrong guess costs a decision. Never derive one from another: an expert has not agreed to be asked less.

## Risks

- The priority and "easy to undo, about how" are the agent's judgement. dev3 can enforce the switches and record what was reported, but it cannot detect a decision the agent never reported.
- dev3 checks the kinds the coordinator names, so a wrong label passes. A changed switch is enforced at once, but the coordinator's text names it only from its next turn.
- Levels can still inflate. If most questions are P0 to P2, the order is worthless: look at the distribution before adding rules. The trial was one model reading one person's past questions, knowing the purpose; no live agent was measured.
- Undoing late can be expensive once other work builds on a decision.
- Terminal coordinators have no dev3 question cards. What they can support is open.

## Alternatives rejected

- **A score computed from facts** (what is blocked, deadline, cost of silence, time to answer): precise in appearance, hard to explain, and a new scale to learn beside P0 to P4.
- **"Depends on" links between questions:** a second structure to show, explain and keep correct, for what asking later already solves.
- **A percent slider for autonomy:** nobody can say what 70% allows.
- **Three or five autonomy levels:** the first were too few, the second a staircase over the four switches.
- **The four switches open in that menu:** it is already taller than a small screen, so a new setting there gets one row at most.
- **A chip by the message field, the task header or the side panel for the switches:** one more thing always on screen. They are read rarely and belong with the model settings.
- **A global inbox for all boards:** one more place to visit, and it bypasses the coordinator, who can make a question unnecessary.
- **Other places for "Decided for you":** a message in the chat scrolls away among the others; a section of the side panel is out of sight when the panel is closed.
- **Deciding when the person does not answer:** turns absence into consent.
- **A menu to change a question's priority:** answering takes less time than sorting.
- **Learning the limit from past answers:** see above. It also moves without the person noticing.

## How to continue

Read the Proposed part with the maintainer's later choices first. Start with what shows or orders decisions; widen what the coordinator may settle only once its decisions are visible.
