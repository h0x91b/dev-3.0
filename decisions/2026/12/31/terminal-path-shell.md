# Quote terminal file arguments for the connected pane

## Context

The desktop and remote viewers inserted backslash-space even on Windows. The viewer OS cannot identify the shell, and a host default cannot identify a specific pane.

## Investigation

[PowerShell](https://learn.microsoft.com/powershell/module/microsoft.powershell.core/about/about_quoting_rules) treats typographic apostrophes as quotes too. [cmd](https://learn.microsoft.com/windows-server/administration/windows-commands/cmd) expands `%NAME%` even in double quotes; the matrix's batch-file `%%` escape does not apply to interactive input.

## Decision

Send only the dialect from the connected launch record in native attach and post-bind role frames. Quote uploaded paths together in `src/shared/terminal-paths.ts`; keep POSIX backslash-space for ordinary names, but single-quote shell syntax. Reject control bytes, unknown shells and ambiguous cmd arguments, including paired percent signs across files.

## Risks

These are arguments at a word boundary, not insertions into an existing string literal or a nested interpreter started manually. The launch record describes the root shell, not arbitrary programs subsequently run inside it.

## Alternatives considered

Guessing from drive letters cannot distinguish PowerShell from cmd. The Windows shell matrix types the actual words into ConPTY and compares native argv instead of testing a second quoting algorithm through a batch file.
