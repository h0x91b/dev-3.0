# A chat pinned to a subscription asks before an API key pays

## Context
dev3 never moves the user's work from a subscription to a paid API key without asking. Auto chats and subagent roles held to
that; a chat on an account the user picked did not. When its Claude subscription was signed out and the same account signed
in with an API key, the next message, the queue and the next request of a running turn were paid by the key, unasked.

## Investigation
- Reproduced with the built worker and a fake provider (`account-provider-gone`, case `keyOfTheSameProvider`). A running
  turn moved too: the worker asks for the account's credential before every request.
- The ledger never named the payer. It can be told only from a run's cost: pi reports none for a subscription. A run with no
  model call, or a cost its subagents may have made, tells nothing.

## Decision
- A picked account is stored with what paid for it then: `harnessPayment` on the task or added chat, `payment` on each run's
  `run-start`. Both are additive; an older dev3 ignores them.
- `chosenPayment` (`src/bun/harness/chat-payment.ts`) reads the choice: the stored one, over which only a later subscription
  run wins. With nothing stored, the newest run whose cost tells it. Still unknown and a key would pay: the chat asks once.
- The host checks at `send()`, which every turn passes, and before a message is filed or a run is retried or resumed. It
  throws `HarnessPaymentQuestionError`: nothing is sent, the message and the queue stay, and the chat shows the question.
- The worker gets `keepSubscription` and `holdToSubscription` checks each request of the turn, its compaction and its
  handoff summary. A key that replaced the subscription mid-turn stops the turn there.
- Yes stores `api` for this chat and account. No stores `declined`, and the card then offers signing in or another account.
- Another model on the same account is not a yes. Another account, or taking a chat off Auto by hand, is a new choice.

## Risks
- A key that an older dev3 used after the choice was stored is not a yes: this dev3 asks about it.
- A default-model launch on an account with both a subscription and a key cannot tell which will pay, so its chat asks once.
- After a yes, a reply that stopped midway needs Retry, and a queue the user stopped stays stopped.

## Alternatives considered
- **Refuse as Auto does**: the user picked this account, so a key there may be what they want; a refusal hides that choice.
- **A notice after the switch**: the money is already spent.
- **One yes per account**: it would cover chats the user never saw the question in.
