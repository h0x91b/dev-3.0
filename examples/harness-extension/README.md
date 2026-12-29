# Conversation extras — a sample dev3 conversation extension

For dev3 tasks (the ones that show a conversation instead of a terminal), it adds three things:

- a CSV/TSV fence in an agent reply draws as a table (`harnessMarkdownBlocks`);
- a `bash` call that ran tests gets a one-line passed/failed summary above dev3's own card (`harnessToolRenderers`);
- a "Tool tally" side panel counts the tools the agent used; open it with ⇧⌘P → "Open Tool tally" (`harnessPanels`).

Try it without installing: `dev3 extension dev examples/harness-extension`, then open the printed URL. It opens a sample conversation with a CSV fence and test runs in it.
Install: Settings → Extensions → **Install from folder or zip…** → pick this folder, or drop it on that page (desktop app only).
How it works and how to write your own: [`docs/extensions.md`](../../docs/extensions.md).
