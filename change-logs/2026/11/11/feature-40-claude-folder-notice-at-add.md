Short: See which Claude folder a project uses

Adding or cloning a project now says which Claude folder its agents will use and whether that folder has a login yet, or that the per-project folder was refused because git does not ignore its login file or could not check it; `dev3 projects add` and `clone` print the same line. Turning "Each project uses its own Claude folder" on or off now asks first when active tasks would lose the ability to resume their conversations.

Contributed by @fallenfuzz (h0x91b/dev-3.0#2283)
