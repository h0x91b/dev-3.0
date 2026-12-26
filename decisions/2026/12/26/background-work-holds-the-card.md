# A dev3 Agent card waits for background work, and the agent says what is a service

Supersedes "The card does not stay In Progress for a command" in [background-bash-commands](../24/background-bash-commands.md).

## Context
A turn that ended sent the card to Your Review even while a render or a test run of that chat went on. On 2026-12-26 six cards stood there with live commands, the longest for nine more minutes, and Task Watch woke coordinators for each. Subagents already held the card; commands did not, because a dev server never ends.

## Decision
- **One question, one source.** `workBeside` (`src/bun/harness/beside.ts`) reads the run ledger, where the command desk (the one the restart gate leases from) and the subagent desk write: what still runs whose end will wake the agent. The card, its reason, Task Watch, automation outcomes and the boot check all ask it. After the user's Stop or a failed run a command's end wakes nobody, so it holds nothing.
- **The signal is the agent's word.** `bash` takes `service: true` for what never ends by itself, and `background_command` marks a command that already runs, such as one that moved after two minutes. A service never holds the card.
- **A forgotten flag has a bound.** A command that is no service and has no `timeout` of its own holds the card until it wrote nothing for 30 minutes, and never past 2 hours. dev3 then records it as a service and the card goes to Your Review, where it says that a command still runs. With a `timeout`, that is the bound, and the tool text tells the agent to give one to a long finite job, such as a video render piped through `tail`.
- **No gap between turns.** A result that came as the turn ended, or that died with an earlier dev3, keeps the card until its turn starts. If none starts, `reconcile` puts the card where the ledger says; at boot after a minute at most.
- **The user comes first.** A failure, an open question, an approval, and a pending completion or cancel request win over whatever runs.
- A record of another dev3 process counts only if it began after the computer's last boot: a pid says nothing across one.

## Risks
- A server without the flag that keeps writing holds the card for 2 hours. The card names the command and its time meanwhile.
- A finite command that is silent for 30 minutes (`… | tail`), or runs over 2 hours, without a `timeout` lets the card go early. That is what every command did before.

## Alternatives considered
- **A listening port means a service:** browser and API tests listen too, so the runs this is about would be missed.
- **Only silence:** agents pipe long runs through `tail`, which are silent to the end, while many servers log all the time.
- **Asking the agent when a command runs long:** a paid turn for a question the flag answers.

Terminal agents set their status through hooks and are not part of this. A Codex or Claude subagent that ends while dev3 is off still leaves such a card in Agent is Working: that state lives in dev3's memory, not in a ledger, so it is a different cause.
