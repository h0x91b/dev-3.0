# A background command is named by the agent, or by what it runs

## Context
The strip above the message box named a background command by its shell text, which starts with `export GH_TOKEN=…` as often as not. A user watched such a line for 25 minutes and could not tell what he was waiting for.

## Decision
- `bash` takes `title`, described as required with `background: true`. **A call without one still runs**: refusing it costs a whole round trip for a label. The schema does not mark it required either, since that would ask for it on every ordinary command.
- `commandName` (`src/shared/background-command.ts`) is the one place that names a command, for the views and for what the agent reads later: the title, else `commandGist`, the command without its leading comments, `export`, `cd`, `set`, `source` and assignments. A call that moves by itself, a subagent's command and an old record have only the gist, unless the agent gave a title anyway.
- The title is kept with `command-started` and cleaned on the host: one line, 100 characters, invisible characters shown, credentials hidden (`redactSecrets`). The command itself is shown unmasked, as before.
- **A title is a claim.** An approval takes it out of the arguments and shows it as a small line under them, marked as the agent's words; one that cannot be shown whole stays among the arguments. While a call waits for the user's decision, the chat names it by its command. The tooltip of a row and of its Stop is the command.

## Risks
- Models may forget the title. The gist of a loop or a function definition still reads as shell.
- `commandGist` is no shell parser. When it cannot read a text it shows more of it, never nothing.

## Alternatives considered
- **A second model call that writes the title:** a bill for every command, and a late label.
- **A title for every command:** tokens on each call, and an ordinary command's row already sits under a sentence of the agent's.
