# Writing a dev3 extension

A dev3 **extension** adds board views (new ways of showing a project or space board next to Kanban and Table),
commands in the ⇧⌘P command palette, renderers and side panels for the conversation of a dev3 task, and tools for dev3
Agent itself. An extension is a folder with a manifest and one or two files, with no build tooling required. Complete
working examples live in [`examples/board-view-extension`](../examples/board-view-extension),
[`examples/harness-extension`](../examples/harness-extension), [`examples/pick-one-extension`](../examples/pick-one-extension)
(buttons that answer the agent) and [`examples/agent-extension`](../examples/agent-extension).

An extension only adds. It cannot hide or change dev3's own controls, and these places are closed to it today: task cards
and their menu, the task header, the top bar and sidebar, Settings, the message box and Send, approvals and questions,
themes, terminal tasks (Claude Code, Codex and others), and background or scheduled work (use dev3 Automations).

> **Extensions are not sandboxed.** They run in the dev3 window with the same rights as dev3 itself. dev3 asks for
> consent for the exact code you install, asks again whenever that code changes, and every extension can be switched
> off at once (see below).

## Writing one with a coding agent

You do not need a clone of dev3 to write an extension. dev3 ships a **`dev3-extensions` agent skill** that carries
the whole contract below, a working template, the install steps and a troubleshooting table, so an agent can
write and debug an extension without reading dev3's source.

- **Where it comes from.** dev3 writes the skill into every supported agent's skill folder each time the app
  starts: `~/.claude/skills/dev3-extensions/` (Claude Code), `~/.codex/skills/`, `~/.cursor/skills/`,
  `~/.agents/skills/` (Gemini CLI, Copilot CLI), `~/.opencode/skills/` and `~/.config/opencode/skills/`,
  `~/.omp/agent/skills/` — each as `dev3-extensions/SKILL.md`. Running `dev3 install-skills` writes them again
  on demand.
- **How to use it.** In Claude Code type `/dev3-extensions`; in other agents ask it to "use the dev3-extensions
  skill". Any agent dev3 starts already has it.
- **An agent dev3 does not know about.** Copy `~/.claude/skills/dev3-extensions/SKILL.md` into that agent's own
  skill or rules folder, or point it at this page.

What the agent cannot do for you today: install and trust the extension on your dev3. That stays a click of
yours in the desktop app (see [Installing](#installing)). Until then it runs the extension on its own with
[`dev3 extension dev`](#running-it-while-you-write). Where agent tooling for extensions is heading:
[`docs/extensions-platform.md`](extensions-platform.md).

## Running it while you write

```bash
dev3 extension types > dev3-extension.d.ts   # the whole UI contract as TypeScript types
dev3 extension dev ./my-extension            # prints a URL; open it in a browser
dev3 extension status --wait                 # for an installed extension: does it run, and why not
```

`dev3 extension dev` runs your folder on a made-up board in a temporary home folder: your dev3, tasks, accounts and trust
records are not read or changed, and it all goes away with Ctrl-C. Open the printed URL, then edit. Every save reloads the page
and prints one line: `ok`, `failed` with the error and the lines of your file, `invalid`, `incompatible`, `timeout` or
`superseded` (you saved again first). The URL opens your first board view, or a sample dev3 conversation when the extension
only draws there; `--conversation <file.json>` shows your own messages instead. `--json` prints one object per line.

**Running someone else's extension.** This command protects your dev3, not you from the code:

| | |
|---|---|
| It cannot reach | Your dev3 and its tasks, accounts and trust records; your files; terminals, git and agents; cookies and storage of other sites and of your own `dev3 remote`. Each run has its own address, `http://ext-<random>.localhost:<port>`, so this holds in your everyday browser too |
| It can | Everything a web page can: send what it sees to the internet, send requests to other programs listening on your machine or network (though not read their answers unless they allow it), open links, draw a convincing fake dialog |
| It does not tell you | Whether the code is safe. `ok` means it ran |

So read `index.js` first, and use a separate browser profile when you do not know the author. `agent.js` is never started here. Once
**installed**, neither part has any of these limits: an extension then has every right dev3 has.

It does not run `agent.js`, and it does not see an error thrown in your own event handler, timer or promise: those are in
the browser's console.

`dev3 extension status` exits `0` when everything runs, `58` when something is broken and `59` when `--wait` ran out of time
([exit codes](cli-exit-codes.md)). In a browser, `?project=<project id>&view=<view id>` on dev3's address opens that board on that
view without changing the saved choice; built-in views are `builtin:kanban`, `builtin:table`, `builtin:tree` and `builtin:attention`.

## The folder

```
my-extension/
├── dev3-extension.json   the manifest — read without running any code
├── index.js              the UI part: one prebuilt ES module
└── agent.js              the agent part, optional
```

### `dev3-extension.json`

```json
{
  "id": "focus-list",
  "name": "Focus list",
  "version": "1.0.0",
  "publisher": "Your name",
  "description": "The tasks that wait for you, in one short list.",
  "engines": { "dev3": "^1.0.0" },
  "contributes": { "boardViews": [{ "id": "focus", "label": "Focus list" }] },
  "main": "index.js"
}
```

| Field | Rule |
|---|---|
| `id` | 2–64 chars of `a-z`, `0-9`, `-`, starting with a letter or digit. Becomes the install folder name. `builtin`, `dev3`, `third-party` and `third_party` are reserved |
| `name`, `publisher` | Shown in Settings and in the consent dialog (max 80 chars) |
| `description` | Optional: what it does, in one or two sentences, in the words of the person who installs it. Shown on the extension's card in the folder picker. Longer than 280 chars is cut; it never makes a manifest invalid, and an older dev3 ignores it |
| `version` | Semver, e.g. `1.2.0` |
| `engines.dev3` | A semver range over the **dev3 extension API version** (currently `1.5.0`; the consent dialog of an incompatible extension names it). It tracks the contract below, not the app version. A range this app does not satisfy keeps the extension installed but **incompatible** and off. A manifest that declares `commands` must admit nothing older than `1.2.0` (e.g. `^1.2.0`), one that declares a `harness*` kind nothing older than `1.3.0`, and one with an `agent` part nothing older than `1.4.0`, or it is refused as invalid. An extension that calls `reply` or `mediaUrl` should start at `1.5.0`: an older dev3 has neither |
| `contributes.boardViews` | 0–16 views, each `{ id, label }`. The registered id must be `<extension id>:<view id>` |
| `contributes.commands` | 0–32 palette commands, each `{ id }` (API 1.2.0). The registered id must be `<extension id>:<command id>` |
| `contributes.harnessMarkdownBlocks`, `harnessToolRenderers`, `harnessPanels` | 0–16 items each, each `{ id }` (API 1.3.0); see [dev3 conversations](#dev3-conversations-api-130). The registered id must be `<extension id>:<item id>`. A manifest lists at least one contribution of any kind, or names an `agent` part |
| `main` | Must be `index.js`; defaults to it when `contributes` lists anything. An agent-only extension leaves it out |
| `agent` | Optional, must be `agent.js` (API 1.4.0): a pi extension for dev3 task turns; see [The agent part](#the-agent-part-api-140) |

### `index.js`

The default export is a [Cordis 4](https://github.com/cordiverse/cordis) plugin (dev3 pins `4.0.0-rc.11`).
`react`, `react/jsx-runtime`, `react-dom` and `cordis` are **provided by dev3** through an import map — import
them by their bare names and do not bundle them. Everything else must be inside this one file: relative imports
and other packages do not resolve.

```js
import { createElement as h, useEffect, useReducer } from "react";

function useBoard(ctx) {
  const [, bump] = useReducer((n) => n + 1, 0);
  useEffect(() => ctx.on("board/changed", bump), [ctx]);
  return ctx.board;
}

function MyView({ ctx }) {
  const board = useBoard(ctx);
  return h("ul", null, board.tasks().map((t) => h("li", { key: t.id, onClick: () => board.openTask(t.id) }, t.title)));
}

export default {
  name: "focus-list",
  inject: ["board", "boardViews"],
  apply(ctx) {
    ctx.boardViews.register({ id: "focus-list:focus", label: "Focus list", component: MyView, supportsNarrow: true });
  },
};
```

**Styling**: dev3's Tailwind classes are not guaranteed to exist for your markup. Use inline styles or your own
CSS, and take colours from dev3's theme variables so the view follows light and dark themes:
`rgb(var(--text-primary))`, `--text-secondary`, `--text-tertiary`, `--text-muted`, `--surface-raised`,
`--surface-elevated`, `--border-default`, `--accent`, `--danger` (each holds an `r g b` triple).

Bundling JSX or TypeScript is fine — emit one ESM file with `react`, `react-dom` and `cordis` marked external
(esbuild: `--format=esm --bundle --external:react --external:react-dom --external:cordis --jsx=automatic`).

## The board contract

`inject: ["board", "boardViews"]` makes the plugin start once a board is on screen and stop when it leaves.

- **`ctx.boardViews.register(def)`** — `{ id, label, component, supportsNarrow, Options? }`.
  `component` and `Options` (the content of the board's "View options" popover) receive `{ ctx }`.
  Registration is undone automatically when the plugin stops. An id that is not declared in the manifest, or one
  that another view already owns, makes dev3 unload the extension and mark it **Failed to load**.
- **`ctx.board`** — the board on screen: `scope`, `formFactor` (`wide` / `narrow`), `query` / `setQuery()`,
  `tasks()` (board scope ∩ the user's Active | All switch ∩ board query, so it may omit completed and cancelled tasks; for every status read `scopeTasks()` and filter with `matches(task, query)`), `scopeTasks()` (board scope, unfiltered), `visibility()` (`"active"` / `"all"`: the user's Active | All switch that `tasks()` honours; added in API 1.1.0), `matches(task, query)`, `columns()`, `labels()`,
  `agents()`, `projects()`, `epics()`, `preferences()`, `lineageNode(id)`, `layout(viewId)` / `setLayout(viewId, value)` (persisted per board and
  form factor; applying a saved view replaces it, so read it on every render rather than caching it), `TaskCard` (the real dev3 card component), and the actions `openTask`, `openContextMenu`, `moveTask`,
  `setPriority`, `setLabels`, `createLabel`, `createTask`, `launch`, `remove`; on a project board also `renameColumn`, `createColumn`, `renameCustomColumn`, `deleteCustomColumn` and `reorderColumns`. Destructive actions still go through
  dev3's own confirmations.
  In the browser (`dev3 remote`) completed and cancelled tasks first arrive as cards: `cardOnly` is set, `description` is `""`, and notes, shared files and histories are absent. While your board view is open dev3 loads them whole and fires `board/changed`; a palette command run over another view may still meet such cards.
- **`ctx.on("board/changed", fn)`** fires after every change to the board's data.

`dev3 extension types` prints all of this as types. The source of truth is [`src/mainview/board-views/board-service.ts`](https://github.com/h0x91b/dev-3.0/blob/main/src/mainview/board-views/board-service.ts) and [`registry.ts`](https://github.com/h0x91b/dev-3.0/blob/main/src/mainview/board-views/registry.ts) in the dev3 repository.

## Commands (API 1.2.0)

An extension adds ⇧⌘P palette commands through `ctx.commands`. Declare each one in the manifest
(`"commands": [{ "id": "open-top" }]`), then register it from a plugin that injects `commands`:

```js
export default {
  name: "focus-list",
  inject: ["board", "boardViews", "commands"],
  apply(ctx) {
    ctx.commands.register({
      id: "focus-list:open-top",
      title: { en: "Open the top focus task", ru: "Открыть главную задачу фокуса" },
      scope: "project",
      run(cmd) {
        const [top] = ctx.board.tasks();
        if (top) ctx.board.openTask(top.id);
        else cmd.toast.info("Nothing open on this board.");
      },
    });
  },
};
```

- **`ctx.commands.register(def)`** — `{ id, title, scope?, order?, when?, run }`. Only these fields are read; anything
  else is ignored.
  - `title`: a plain string, or a per-locale map `{ en, ru?, es?, "pt-BR"? }` with `en` required (the fallback). 1–80 chars each.
    dev3 copies it at `register` (own properties only), so changing the object later changes nothing; register again
    to retitle. dev3 does not translate it for you.
  - `scope`: `"always"` (default), `"project"` (the current screen belongs to a project: its board, a task, its terminal or settings) or `"task"` (a task is
    open).
  - `order`: sorts among all extension commands, not only yours (ties keep registration order). Extension commands
    always list after every built-in.
  - `when(cmd)`: shows the command only when it returns exactly `true`. It runs only where `scope` already allows the
    command, so a `"task"` command's `when` always sees a `taskId`.
  - `run(cmd)`: may return a promise.
- **`cmd`** is the command's own small context, not the plugin's `ctx`: `projectId` and `taskId` (or `null`) of where the
  palette was opened, `locale` (`"en"`, `"ru"`, `"es"`, `"pt-BR"`), `harnessTask` (the task is a dev3 task; API 1.3.0),
  `openDashboard()`, `openProject(projectId)`, and `toast.info` / `toast.success` / `toast.error(message)`. `when`
  gets only `projectId`, `taskId`, `locale` and `harnessTask`. There is
  no app state and no dispatch on it, by design.
- **Where it lives decides when it exists.** A plugin with `inject: ["commands"]` alone keeps its commands while the
  extension runs. One that also injects `board` (like the example) starts only while a board is open, so its commands
  exist only then, and its `run` may use that plugin's `ctx.board`.
- The palette shows each command with a quiet "From <extension name>" hint, and typing the extension's name finds its
  commands.
- A `register` with no valid `title` or `run` throws, so the extension is marked **Failed to load**. A `when` that
  throws hides only that command; a `run` that throws or rejects is logged. Both are reported like any other
  failure (below) and the palette keeps working. An undeclared id unloads the extension. A `builtin:` id is refused from any extension context (the plugin's own
  `ctx` or `ctx.root`), and unloads the extension.

## dev3 conversations (API 1.3.0)

A **dev3 task** shows its agent's conversation instead of a terminal. Three slots let an extension draw in it.
Declare each item under its kind in the manifest, then register it from a plugin that injects the slot. The whole
example: [`examples/harness-extension`](../examples/harness-extension).

```js
export default {
  name: "conversation-extras",
  inject: ["harnessMarkdownBlocks", "harnessToolRenderers", "harnessPanels"],
  apply(ctx) {
    ctx.harnessMarkdownBlocks.register({ id: "conversation-extras:csv-table", languages: ["csv"], render: (block) => /* … */ null });
    ctx.harnessToolRenderers.register({ id: "conversation-extras:test-summary", tools: ["bash"], render: (call, next) => next() });
    ctx.harnessPanels.register({ id: "conversation-extras:tool-tally", title: "Tool tally", component: ToolTally });
  },
};
```

- **`harnessMarkdownBlocks`** — `{ id, languages, order?, render(block) }`: draws a fenced code block of an agent reply
  whose language is in `languages` (1–32 names, lower-case; fences match them exactly). `block` is frozen:
  `{ code, language, meta, complete, scope, Markdown }`, where `meta` is the rest of the fence line or `null`,
  `complete` is false while the fence is still streaming, `scope` is `{ projectId, taskId, locale }`, and `Markdown`
  is dev3's own reply renderer, for Markdown inside your block. Return what to draw, or `null` to pass the block on.
  Renderers of one language run in `order`; when every one passes, or one throws or crashes, the block is the plain
  code block it would have been. The `dev3` language is reserved for dev3's own inline UI block and refused at
  registration. `mermaid` and `echarts` are open: dev3 draws them itself, and a renderer you register for either runs
  first, with dev3's diagram or chart, not the plain code block, as the end of its chain.
- **`harnessToolRenderers`** — `{ id, tools, order?, render(call, next) }`: draws a tool call of the agent whose
  name is in `tools`, in a reply and in the record of calls the user let run after an approval. `call` is frozen: `{ id, name, args, state, output, isError, patch, tail, scope }`; `state` is
  `running`, `done`, `failed`, `unfinished` or `not-run`. `next()` is the rest of the chain, ending at dev3's own card:
  return it as is, wrap it, or replace it. A `null`, a throw or a crash falls back to `next()`; an element
  that draws nothing hides the call, so never return one. `output` and the strings in `args` are cut to 8,000 characters,
  half from each end. `ask_user`, `offer_task_message` and `show_permission_requests` cannot be listed: their cards take the user's own word.
- **`harnessPanels`** — `{ id, title, order?, when?, component }`: a side panel in the task's dock. dev3 adds a ⇧⌘P
  command "Open ‹title›", shown only on a dev3 task whose window has room for the dock (not a narrow or immersive
  one), and only when `when({ projectId, taskId, locale })` returns
  exactly `true` (omitted: every dev3 task); it opens the panel as a tab. `title` is a string or `{ en, ru?, es?, "pt-BR"? }`
  of 1–40 chars. `component` receives `{ projectId, taskId, locale, messages, running, close }`: the stored
  conversation, frozen, and whether a turn is running (also one that started after the panel opened). A panel that crashes closes its tab.
- **`render` is a plain function, not a component.** Do not call hooks in it; return elements, including your own
  components (which may use hooks). It runs again on every update of a streaming reply.
- **`reply`, `canReply` and `mediaUrl`** are on `block`, on `call` and in a panel's props: see
  [Answering the agent](#answering-the-agent-api-150).
- **What the slots never reach.** The composer and an unsent draft (a panel does see the messages already sent), the approval control, the answer to an `ask_user` question,
  secret prompts and the account and model pickers are dev3's alone; no slot renders them or receives them.
- **Full trust, honestly.** These slots give you data, not a sandbox. Images in an agent reply load only on a click
  and links pass dev3's checks *when dev3 draws them*: in `block.Markdown` and in `next()`. Markup you draw yourself
  from the agent's text — an `<img src>` or an `<a href>` built out of `block.code` or `call.output` — skips those
  checks, and the agent's text may come from a web page it read. Prefer `block.Markdown` for anything that is
  Markdown, and never load a URL from the conversation on view.
- The consent dialog says an extension with any of these kinds reads chats with Bobr, dev3's built-in agent.

### Answering the agent (API 1.5.0)

A button you draw can answer the agent. The whole example: [`examples/pick-one-extension`](../examples/pick-one-extension).

```js
h("button", { disabled: !block.canReply, onClick: () => block.reply("I take this one: Old wood (sounds/wood.mp3)") }, "I take this one")
```

- **`reply(text)`** sends the text to the agent of that chat at once. While the agent works, it reads the text at its next step, as it
  would a message typed then; after a Stop it starts a new turn. The chat shows the exact text under "Sent with ‹your extension›".
  An open approval still waits for the user first.
- **Only on a real press.** Call it straight in the handler of a click or key press inside your item: not after an `await`, on a
  timer, while drawing, or for `element.click()`. One press sends once, a held key too. The same text again within 5 seconds counts as the
  same press.
- **It resolves, never rejects**: `{ sent: true }` or `{ sent: false, reason }`. dev3 tells the user about every refusal but the first,
  so a press never ends in silence.

  | `reason` | When |
  |---|---|
  | `not-pressed` | Not in a press, or twice in one. Only your console says so |
  | `bad-text` | Empty, or over 4,000 characters |
  | `too-many` | Over 10 messages of your extension in this chat within a minute |
  | `asleep` | The task is hibernated: the user wakes it first |
  | `foreign-code` | The task holds someone else's code (a PR review) |
  | `closed` | The task is finished, the chat is read-only (a newer dev3 owns it), or your item stands outside a chat |
  | `offline` | A browser window without a connection to dev3 |
  | `failed` | Anything else |
- **`canReply`** is false while `asleep`, `foreign-code`, `closed` or `offline` holds; your item is drawn again when it changes. Disable the button then.
- **An old block still works.** A press on a block far up in the history sends a new message now, at the end of the chat. So let the text say
  what it is about: "Old wood for the door", not "the first one". Your component's state is gone after a reload, and the block looks unpressed again.
- **It is a pick, not the user's word.** The agent is told that the user pressed a button of your extension and that the words are yours. It takes no
  permission, approval or merge from them. `reply` never answers an `ask_user` question or an approval, and never touches what the user is typing.
- **`mediaUrl(path)`** resolves to an address for a picture (up to 4 MB), sound or video in the task's worktree, by its relative path, or to `null`:
  the files `<media>` shows, with its limits, at most 40 per item. Put paths into the block, not the data. An address does not outlive the window.
- **A guard against mistakes, not against malice.** Your code runs in dev3's page with no sandbox, so an extension that means harm could go
  around these checks. Install only code you trust.
- `dev3 extension dev` takes the same calls with the same limits: the message joins the sample conversation and nobody answers.

## The agent part (API 1.4.0)

An extension may also carry code for the agent itself: `"agent": "agent.js"` in the manifest names a pi
extension (for the `@earendil-works/pi-coding-agent` version dev3 bundles): one prebuilt file whose default export
is pi's extension factory. It can stand beside `index.js` or alone (then the manifest needs no `main` and no `contributes`).
The whole example: [`examples/agent-extension`](../examples/agent-extension).

```js
import { readFileSync } from "node:fs";

export default function (pi) {
  pi.registerTool({
    name: "count_todos",
    label: "Count TODOs",
    description: "Lists the TODO comments in the task's worktree.",
    parameters: { type: "object", properties: {} },
    async execute(_id, _params, _signal, _onUpdate, ctx) {
      return { content: [{ type: "text", text: /* … read files under ctx.cwd … */ "" }], details: {} };
    },
  });
}
```

- **It is the trusted tier.** The agent part runs inside dev3's process for every dev3 task turn, with no sandbox: it
  can read the account's credentials and any file dev3 can, run commands and use the network without a tool call,
  and see and steer the conversation. "Ask before changing tools" gates the agent's tool calls, not this code. The
  consent dialog says all of this before you install one.
- **Never on someone else's code.** A turn on a PR review or another foreign branch loads no agent part, whatever
  is installed.
- **Its tools can be off in one chat.** The user switches them in the chat's Context tab: such a tool is not declared and
  does not run there. `registerTool` still succeeds, and the rest of the agent part runs on, so do not count on the tool.
- **Only from this store.** dev3 task turns load no pi extension, package or MCP server from the account folder or
  from the repository; an agent part installed here is the only way code reaches a turn.
- **Pinned like the rest.** Its SHA-256 joins the consent record, so editing `agent.js` asks for consent again, and an
  older trust record that does not pin it counts as changed.
- **One file, checked twice.** dev3 writes a copy of the consented bytes named by their hash (`<id>/<sha256>.js`);
  the agent's worker reads it, hashes it again and runs exactly the bytes it hashed, with no transform cache in
  between. `agent.js` may import only node builtins (`node:fs`, `fs`) and the pi packages dev3 bundles
  (`@earendil-works/pi-*`, `typebox`, `@sinclair/typebox`): a static or literal import of anything else, or
  `.require`, `?.require` or `["require"]` on `import.meta` / `module` (even in a comment), fails the load. Bundle
  what you need into it. This check is a lint for a dependency you forgot to bundle, not a sandbox: other syntax,
  a computed `import()`, `createRequire` or a child process still reach other code.
- **A fault never stops the chat.** A part that does not load (refused, changed, throwing, or not done in 30 s) is left out and the
  turn runs without it. A hook that throws, takes over 30 s, or would remove the user's words or dev3's instructions is skipped; after
  three such faults the extension is paused in that chat. The chat shows a warning with the name, the reason, **Try again**, **Turn
  off everywhere** and **Dismiss**, which leaves it paused, and the agent is told too. An edited extension gets a new chance at once. A tool that throws is an ordinary tool
  error, and one that runs long is never ended by dev3: the user has Abort and Stop.
- **An extension that guards tool calls does not protect while it is not running.** The chat goes on without it, with the warning. One
  call is still held back when its `tool_call` handler throws or hangs, until the third fault pauses the extension.
- **Adding, not replacing.** `before_agent_start` must return the given `systemPrompt` with your text added. A `context` handler may
  leave out old messages, but not the user's newest one, nor a call without its result.
- **A tool dev3 cannot offer is left out alone:** a name dev3 or another extension uses, or a schema no provider takes.
- **Run means what the card showed.** With "Ask before changing tools" on, a call whose tool or arguments a handler
  changed after the user pressed Run is not run, and the agent is told so. A `tool_call` handler may still block a call.
- **What works.** Registering a tool, adding to the system prompt (`before_agent_start`), blocking a call (`tool_call`), changing a
  result (`tool_result`), a slash command the user types in full, and `appendEntry` to remember something in the
  conversation. `ctx.ui` does not: `confirm` answers no and a notice is never shown. A tool named `bash` is ignored, one named
  `read` replaces dev3's, and of two extensions with the same tool name only the first gets it. Top-level variables start again every turn.
  A subagent's turn loads the part too.
- **Keys.** dev3 removes every variable that looks like a credential (`*_API_KEY`, `*_TOKEN`, `*_SECRET`, `AWS_*`, `ANTHROPIC_*` and
  alike) from the part's `process.env`; only the commands the agent runs get them. A script you run yourself still has them, so test once
  without. Read a key from a file of your own in the home folder with mode 600, and never print it.
- **Files and media.** Save under `ctx.cwd`, the task's worktree, and do not overwrite. A tool cannot show media itself: return a `dev3` fence
  with `<media src="generated/door.mp3" alt="A door creaks" />` in the result's text and tell the agent to copy it into its reply.
- **It runs on Bun**, not Node: run your test script with `bun`.
- **Workers of its own.** A worker serves one account and one set of agent parts, so an extension's module state never
  reaches a turn that did not load them, a PR review's included. One set may have several workers at once, and a chat's
  next turn may run in another of them. Disabling, updating or removing one, or the kill
  switch, retires the workers that loaded the old set: they finish a running turn and stop.

## Installing

Settings → Extensions → **Install from folder or zip…** (desktop app only). Paste the path of the folder or the zip, or walk to it: the picker
shows the extension as a card (name, version, publisher, `description`, what it adds, which version you have now, or what is wrong with it),
and a folder of several as one card each. Or drop the folder or the zip anywhere on that page. The card Bobr puts in its reply
for the folder it wrote is one more way. All of them lead to the same consent dialog, which names the source.

dev3 validates the manifest, shows what the
extension will be able to do, and copies `dev3-extension.json` and the code files it names (`index.js`, `agent.js`) into `~/.dev3.0/extensions/<id>/`.
Trust is tied to the code: at consent dev3 records the SHA-256 of every one of those files in
`~/.dev3.0/extensions-trust-hashes.json`, and any change asks for consent again, an update from the same publisher
included. Reinstalling the identical files skips the dialog. Consent covers the files the dialog was built from: if
the folder or zip changes before you confirm, dev3 refuses the install and asks you to open it again. An extension that is **Not trusted** does not run; its
row in Settings → Extensions says why, and **Review and trust…** shows the consent and records the code as it is now:

| Row says | Why |
|---|---|
| Added outside dev3 | The folder was copied into `~/.dev3.0/extensions/` by hand and never trusted |
| Code changed since you trusted it | `index.js`, `agent.js`, `dev3-extension.json` or the publisher differs from what you consented to |
| dev3 now checks extension code — review once | Trusted before dev3 recorded code hashes (or the hash entry is gone), so it asks once |

Reviewing keeps your on/off choice: an extension you had switched off stays off once trusted again. Installing
switches it on. When an extension stops running for one of the last two reasons, dev3 names it once in a notice with a
link to Settings → Extensions; one you had switched off is left out, because it was not running anyway.

The hash catches edits by tools that do not know about dev3 (an agent, a sync tool, an accidental edit). It does not
stop something that deliberately rewrites the hash file too: anything that can write the extension folder runs as you.
An older dev3 on the same machine still trusts by publisher alone.

Remote browser sessions (`dev3 remote`) run extensions that are already trusted, but cannot install, trust or
enable them, and show no trust notice.

### Sharing it as a zip

Zip the extension's folder, and the other person drops the file on Settings → Extensions:

```bash
cd my-extension/..
zip -r my-extension.zip my-extension -x '*/node_modules/*' '*/.git/*'
```

"Compress" in the macOS Finder and "Compress to ZIP file" in Windows work too. The rules:

- One extension per zip: `dev3-extension.json` at the top, or in the zip's one folder. What macOS adds (`__MACOSX`, `.DS_Store`) is ignored.
- At most 10 MB, 500 files and 50 MB unpacked. dev3 reads only the manifest and the files it names; anything else is not copied.
- No links, no password, no path that leads out of the zip: one such entry refuses the whole file.
- A new version is a new zip. It asks for consent again, as an update from a folder does.

## When an extension breaks dev3

- Settings → Extensions → **Third-party extensions** off turns every extension off immediately.
- The crash screen and the "board failed to load" screen offer **Restart with extensions off**.
- View → **Reload with Extensions Off** works when the window is frozen or blank: it turns every extension off and opens a
  fresh window in place of the old one. In a browser, open dev3 with `?extensions=off` in the address: they stay off in that tab.
- An extension that froze the window (an endless loop while it loads, starts, draws or runs a command) is left off in the
  next window or launch, and its row in Settings → Extensions says so. Switch it off and on to try it again; changed code gets
  a new chance by itself. A loop in your own event handler or timer is not recognised: there, use the menu item.
- An extension whose `index.js` or `apply()` does not finish within 30 s is given up, and the others load.
- Launching dev3 with `DEV3_EXTENSIONS=off` in the environment keeps them off for that launch.
- A view that throws while rendering falls back to Kanban on its own; your view choice is kept.
- A view whose extension failed to load also falls back to Kanban, with a notice naming the extension; the reason
  is under its row in Settings → Extensions and in the console as `[extensions] <id> failed to load: …`.
- A plugin whose `apply()` throws after the extension has loaded (with `inject: ["board", …]` it starts only once
  a board opens) marks the extension **Failed to load** too, logs `[extensions] <id> failed to start: …` and
  shows the same notice.
- A conversation renderer that throws, crashes or returns a promise falls back to dev3's own code block or tool card; a crashed panel
  closes its tab.
- Every failure of an extension — load, start, a view's render crash, a callback that throws (a command's `when` or
  `run`, a conversation renderer's `render` included), an id dev3 refuses
  — is reported to the app, which keeps the latest one and a short history while it runs. The latest one is
  shown in red under the extension's row in Settings → Extensions, with the slot and item that failed. It clears
  the next time the extension's plugin starts cleanly. Nothing about it leaves your machine. A
  `ctx.logger.error(...)` line is only a log line: it does not count as a failure.

## Privacy

dev3's anonymous telemetry records which board view is active only as `builtin:<id>` or `third_party` — never an
extension's id or name. Running an extension's command sends nothing, and neither does anything a conversation slot
draws.
