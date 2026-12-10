Short: Extensions can add palette commands

Extensions can now add their own commands to the ⇧⌘P command palette: they list after dev3's own commands with a quiet "From <extension name>" hint, run against a small public context (current project and task, navigation, a toast), and a command that throws is reported on the extension's Settings row without breaking the palette. The extension API is now 1.2.0, and the example extension gained an "Open the top focus task" command.
