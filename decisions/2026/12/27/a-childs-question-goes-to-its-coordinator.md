# A child's question goes to its coordinator first

Superseded in part on 2026-12-31 by `decisions/2026/12/31/one-open-topic-takes-the-question.md`: words typed beside an answer are also held when the copy's topic holds other talk: words the person typed there before the copy was asked; an agent's message or action, or words filed there from the chat, before the answer; or a question of another source, also a settled one. A question now joins its task's open topic.

Part of `human-attention-is-the-scarcest-resource.md`. dev3 Agent only, on both sides.

## Context

Every task asked the person directly, so a coordinator could not answer what they had already said, or what is its to decide. The person met the same matter on several cards.

## Decision

`ask_user` in a task under a coordinator stores the question in the task's own ledger as before, with the coordinator that has it and until when (`question-asked.coordinator`). dev3 brings it to the coordinator as a message. That one does one of three things:

- `answer_task_question` by `user_words`: dev3 checks the quote against what the person wrote in the coordinator's chat. Words from before the question need three words or more, because an old "yes" was about something else. Words typed in a topic need as many at any time: fewer answer that topic.
- `answer_task_question` by `own_decision`: dev3 checks the switches of the coordinator's board and of the task's board, and records it in "Decided for you".
- `ask_user` with `taskQuestionId`: a copy in the coordinator's queue. Either card answers both. What the person typed in the copy's topic since it was asked goes along, so a condition is not lost.

**An answer whose words are unclear waits.** Another matter's question waited in that topic meanwhile, or the coordinator had already replied to those words: dev3 cannot tell what they are about. That is judged once, as the person answers, and recorded with the answer (`held`), so later turns do not change it. The task gets nothing yet. The coordinator is told so with the answer, picks the conditions and hands all of it over with `answer_task_question` by `user_answer`. dev3 finds each condition in what the person wrote since the question, passes it as they spelt it, and sends their answer as they gave it. What they wrote after the answer goes apart, as what counts where the two differ. No timer lets the bare answer out. Until the hand-over is recorded (`answer-handed-over`, in the coordinator's ledger), the topic stays on the agent's turn and each run's note names the question. A coordinator that never runs again, or forgets it, would leave the task waiting for ever, so after the same time it has for a question (below) the question comes back to the person on the task's own card. That card shows the answer they gave, how it was asked and every word they typed in that topic, and one button sends all of it on; they may also answer anew. While the coordinator asks them in that topic what they meant, the time does not run. The person chose this over a warning beside the answer, which only asks the task to behave.

**The task's ledger is the only judge.** Its first settling record wins, so two answers cannot both count, whoever gives them and whichever dev3 process runs.

### When the person is asked directly

| Case | Behaviour |
|---|---|
| `onlyUser`, set by the agent for money, deletion, releases, access, other people's PRs, anything hard to undo | At once |
| P0, or a question with pictures | At once. Harm grows, or the coordinator cannot see what is asked |
| The person leads the task: the newest message in it is theirs, not a coordinator's (`led` records) | At once. Answering a card does not take the lead |
| No live dev3 Agent coordinator above it, a coordinator's own question, an added chat, foreign code | At once |
| The coordinator says nothing: 5 minutes for P1, 15 otherwise | Then |
| It finished, hibernated or was deleted | Within a minute; within 5 once it had put the question to the person. A hibernated one keeps that copy open |
| The person answered its copy, the answer is held and it hands nothing over | After 5 minutes for P1, 15 otherwise, with that answer; looked at every 5 |
| It withdrew its copy, or its conversation was restarted | At once, or within 5 minutes |

Approvals, permissions, sign-ins and "who pays" are not `ask_user` questions. They never take this path.

Silence settles nothing: the only thing a timer does is ask the person. After that the coordinator can no longer decide it.

### What the person sees

The question stays in the task's chat behind a closed chip, not in the amber "needs you" bar, and counts nowhere. The card stays in Agent is Working and says who has it. It can be answered there at any moment. In the coordinator's queue the card, its tab and its side row name the task it is about; the chip opens it. An answer that came through the coordinator says so in both places, and the task's agent reads that a coordinator's own decision is not the person's word.

## Risks

- **No real model was used.** Tests and a synthetic board only: whether coordinators pick the right one of the three ways is unknown until the live trial.
- `onlyUser` is the agent's judgement. The coordinator's own rules and the switches are the second check, and a wrong label passes both.
- The coordinator works on one more message for each question. Whether that saves attention is for the live trial to show.
- `led` starts with the first message after the update. Until then a task counts as led by whoever opened it.
- Questions follow the task's creators, not messages: a coordinator that leads a task somebody else created is not asked.

## Alternatives rejected

- **Moving the question to the coordinator's chat:** it would vanish from the task, and be lost with the coordinator's conversation.
- **Showing it to both at once:** no attention is saved, and they answer over each other.
- **Letting the coordinator answer with `dev3 message`:** nothing would tell an answer from talk, or whose word it is.
- **Waiting for the coordinator without a limit:** a stopped coordinator would hold every task.
- **Terminal coordinators:** they have no tool to answer with. Left for after the trial.
