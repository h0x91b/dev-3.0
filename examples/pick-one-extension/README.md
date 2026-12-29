# Pick one — buttons that answer the agent

An agent of dev3 writes a `pick` fence, and the extension draws a card with a button for each choice. A press sends that choice to
the agent; the chat shows the text and "Sent with Pick one".

````
```pick Which door sound fits?
Old wood | sounds/wood.mp3
Rusty hinge | sounds/hinge.mp3
Castle gate
```
````

The part after `|` is a picture or a sound in the task's worktree, and may be left out. The agent does not know this fence by itself:
tell it once in the chat, or in your project's `AGENTS.md`.

Try it without installing: `dev3 extension dev examples/pick-one-extension --conversation examples/pick-one-extension/conversation.json`, then
open the printed URL. No agent answers there; the message joins the sample conversation.
Install: Settings → Extensions → **Install from folder…** → pick this folder (desktop app only).
How it works: [`docs/extensions.md`](../../docs/extensions.md#answering-the-agent-api-150).
