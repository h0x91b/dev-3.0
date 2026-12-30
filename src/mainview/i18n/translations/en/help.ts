import { OWN_AGENT_FULL_NAME, OWN_AGENT_NAME } from "../../../../shared/own-agent-name";

/**
 * Inline-help topics (bible §5.4): titles/bodies for HelpCard, rendered from
 * the `HELP_TOPICS` registry in `src/mainview/help.ts`. Bullet lists are one
 * key with "\n"-separated items. UI chrome strings for HelpSpot / help mode
 * live under `help.ui.*`.
 */
const help = {
	// ── UI chrome ──
	"help.ui.aboutSection": "About this section",
	"help.ui.modeBanner": "Help mode — click any highlighted zone to learn what it does",
	"help.ui.exitHint": "Esc to exit",
	"help.ui.runTour": "Walk me through the first task",
	"help.ui.whatYouCanDo": "What you can do here",
	"help.ui.explainScreen": "Explain this screen…",
	"help.ui.openShortcuts": "Open keyboard shortcuts",

	// ── Board columns (one topic per status) ──
	"help.board.column.todo.title": "To Do",
	"help.board.column.todo.body":
		"Tasks captured but not started — no worktree, no agent, nothing runs yet. Starting a task gives it an isolated git worktree and a terminal with the agent of your choice.",
	"help.board.column.inProgress.title": "In Progress",
	"help.board.column.inProgress.body":
		"An agent is actively working here. Each task lives in its own git worktree and tmux terminal — click the card to watch it live. Cards move on automatically when the agent finishes or asks something.",
	"help.board.column.userQuestions.title": "User Questions",
	"help.board.column.userQuestions.body":
		"The agent is blocked on you: it asked a question and is waiting. Open the task, answer in the terminal, and the card returns to In Progress by itself. Anything sitting here is a blocker — handle it first.",
	"help.board.column.reviewByAi.title": "AI Review",
	"help.board.column.reviewByAi.body":
		"Work is done and a second agent is reviewing it automatically. No action needed from you — the card moves on by itself when the review completes.",
	"help.board.column.reviewByUser.title": "Your Review",
	"help.board.column.reviewByUser.body":
		"The agent finished and wants your verdict. Open the diff from the task inspector, read the changes, then complete the task — or send it back with comments.",
	"help.board.column.reviewByColleague.title": "PR Review",
	"help.board.column.reviewByColleague.body":
		"The task waits for a teammate's review of its pull request. Track the PR badge on the card; complete the task once the PR lands.",
	"help.board.column.completed.title": "Completed",
	"help.board.column.completed.body":
		"Done and shipped. The task's worktree and terminal were destroyed; its notes, overview and conversation record survive and stay searchable.",
	"help.board.column.cancelled.title": "Cancelled",
	"help.board.column.cancelled.body":
		"Abandoned tasks. Like Completed, the worktree is gone — but the record (notes, overview, history) is kept for future reference.",

	// ── Board chrome ──
	"help.board.filterBar.title": "Search & filters",
	"help.board.filterBar.body":
		"One box searches and filters the board. Type free text to fuzzy-match titles/descriptions, or filter with tokens — priority:P0 label:\"Bug Fix\" agent:Codex status:review type:coordinator space:\"Client X\" epic:\"Payments v2\" children:1801 is:attention is:home is:hidden is:hibernated is:keepalive is:stalled has:port has:pr pr:open pr:merged pr:closed. The P0–P4 priority chips, the label chips and the funnel dropdown all edit these same tokens, so typing and clicking never disagree. The × clears everything. Manage labels in Project Settings → Labels.",
	"help.board.priorityFilter.title": "Priority filter",
	"help.board.priorityFilter.body":
		"Every task has a priority P0 (highest) … P4 (lowest, default P3). Columns always sort by it, so the most important work stays on top. Click a chip to show only that priority; drag a card into another band to re-prioritize it.",
	"help.filters.dsl.title": "Search & filters",
	"help.filters.dsl.body":
		"Type to fuzzy-match titles and descriptions, or filter with tokens: priority:P0 label:\"Bug Fix\" agent:Codex status:review type:coordinator space:\"Client X\" epic:\"Payments v2\" children:1801 is:attention is:home is:hidden is:hibernated is:keepalive is:stalled has:port has:pr pr:open pr:merged pr:closed. Quote multi-word values. children:1801 (or children:project/1801) shows that task with the tasks it created. is:stalled finds in-progress or AI-review tasks with no status change for 4 hours; pr:open/merged/closed match the state of the current pull request. epic:\"Payments v2\" shows one epic's tasks — click a card's epic chip to add it. Combine facets (AND); repeat one facet to broaden (OR). The P0–P4 chips, label chips and the funnel all edit these same tokens. Manage labels in Project Settings → Labels.",
	"help.board.taskCard.title": "Task card",
	"help.board.taskCard.body":
		"The colored dots are parallel agent variants (each in its own worktree), the bell means the agent is calling you, and the #123 badge is the task's PR with its CI and review state. Right-click the card for every task action.",

	// ── Dashboard ──
	"help.dashboard.projects.title": "Projects",
	"help.dashboard.projects.body":
		"Each project is a git repository with its own Kanban board, labels and lifecycle scripts. An Operations board is a virtual project: its tasks run agents in managed folders, without git.",
	"help.dashboard.statsEntry.title": "Productivity Stats",
	"help.dashboard.statsEntry.body":
		"Your Velocity Cockpit — read-only charts of how much you ship: tasks, lines, velocity, streaks. It celebrates progress; it configures nothing.",
	"help.dashboard.projectRow.title": "Project row",
	"help.dashboard.projectRow.body":
		"The count on the right is agents running now. Colored rows underneath are tasks waiting for you — questions and reviews. Click one to jump straight to that task.",
	"help.dashboard.spaces.title": "Spaces",
	"help.dashboard.spaces.body":
		"A space groups projects on this dashboard and nothing more: it never moves files, never touches a board, and one project can sit in several. Click a space to filter the list. The count beside a space is how many projects are in it; the group header in the list adds how many of their tasks are waiting on you. Drag a row to reorder; its ⋯ menu edits which projects belong, renames it, or deletes the grouping — the projects themselves stay.",
	"help.dashboard.addProject.title": "Add project",
	"help.dashboard.addProject.body":
		"Points dev-3.0 at a git repository on this machine — pick a folder you already have, clone a URL, or create an empty repo. Nothing in it is modified by adding it. Every task on the resulting board gets its own branch, folder and terminal. The Operations option makes a board with no git at all, for work that is not code.",
	"help.dashboard.opsBoard.title": "The Operations board",
	"help.dashboard.opsBoard.body":
		"A board for work that is not about a repository: research, one-off scripts, notes to an agent, anything you would otherwise not know where to file. Its tasks get a managed folder instead of a git worktree, so by default there is no branch and no diff; pick a repository as the working folder, or attach one from the Git bar, to get its diff and review — everything else, including the agent and the terminal, works exactly as on a git board. Every install starts with this one, and you can add more.",
	"help.dashboard.firstStart.title": "First start",
	"help.dashboard.firstStart.body":
		"Shown on a new install until a job runs. Connect an AI you pay for, pick a folder, say what you want: dev3 opens a coordinator for that folder and runs the job below it. Skip closes this, and the dashboard keeps a way back.",
	"help.dashboard.firstRun.title": "Getting started",
	"help.dashboard.firstRun.body":
		"Shown until you add your first repository, then it is replaced by the Productivity Stats card. The shortest path is: add a project, open its board, write one task in plain words, and press Save & Start — that launches an agent on it straight away.",

	// ── Task inspector ──
	"help.inspector.panel.title": "Task inspector",
	"help.inspector.panel.body":
		"The command center for the active task, organized into four zones: task identity (top-left), agents & terminal (top-right), branch & PR (bottom-left), runtime & outputs (bottom-right).",
	"help.inspector.contextBar.title": "Task identity",
	"help.inspector.contextBar.body":
		"Who this task is: its status, labels, and the diff badge — click the badge to open the full diff review. The tests toggle includes or excludes test files from diff counts.",
	"help.inspector.sessionBar.title": "Session & agents",
	"help.inspector.sessionBar.body":
		"Drive who works on the task: drop a second agent into the same session, unleash a swarm of bug hunters, and split, zoom or rearrange tmux panes.",
	"help.task.completionStrip.title": "Ready to complete",
	"help.task.completionStrip.body": "The branch merged, or the agent says the work is done. Complete when nothing is left; until then the strip waits here and blocks nothing. The gear opens the setting that stops merge offers.",
	"help.inspector.gitBar.title": "Git & PR",
	"help.inspector.gitBar.body":
		"Everything branch-related: view the diff, rebase onto the base branch, push, open a pull request, merge. Git operations run in a visible terminal so you always see what happens.",
	"help.inspector.runtimeBar.title": "Runtime & access",
	"help.inspector.runtimeBar.body":
		"What the task produces and how to reach it: open the worktree in your editor, run package scripts, start or stop the dev server, inspect ports and shared images.",
	"help.inspector.metadata.title": "Task details",
	"help.inspector.metadata.body":
		"Identity of this task: its description (the agent's prompt), the worktree path on disk — copy it to cd there yourself — and when it was created and last touched.",
	"help.inspector.notes.title": "Notes",
	"help.inspector.notes.body":
		"A durable scratchpad for this task. Notes survive after the task completes and its worktree is destroyed, and future agents can search them — so record decisions and hard-won findings here, not just reminders.",

	// ── Diff viewer ──
	"help.diff.modes.title": "Diff modes",
	"help.diff.modes.body":
		"Uncommitted shows what the agent has not committed yet. Branch shows the whole branch against its base. Unpushed shows commits that have not left for origin. Recent commits shows just the last commit — click the ▾ to view the last 2, 3, 5, or 10 — clamped to this branch's own commits.",
	"help.diff.review.title": "Inline review",
	"help.diff.review.body":
		"Drag across the line gutter to comment on a range. Copy puts the whole review on your clipboard as one prompt; Send types it straight into the agent — the one you last focused when several are running, otherwise the focused pane. Send now in the composer ships a single remark immediately. Sent comments are marked, never deleted — clear them yourself with Reset. The review survives restarts for 3 days.",
	"help.diff.filesAside.title": "Files",
	"help.diff.filesAside.body":
		"Every changed file with its read progress. Tick a file off as you review it — the counter fills as you go. Expand or collapse all files, mark them all read, or click one to jump to it in the diff.",
	"help.diff.githubReview.title": "PR conversation",
	"help.diff.githubReview.body":
		"When the task has a pull request, its GitHub review threads show here and inline on the code — read-only. Toggle resolved threads, refresh, or open any comment on GitHub. Send a thread to the agent as a fix prompt; this surface never writes back to GitHub.",

	"help.diff.execConfig.title": "Files dev3 runs",
	"help.diff.execConfig.body":
		"A RUNS badge marks a changed file whose contents dev3 or your agent executes by itself: .dev3/config.json setup, dev and cleanup scripts and env vars, .mcp.json server commands, .claude hooks. One line here can run anything on your machine, so read the commands rather than skimming the diff. On a task marked as someone else's code, dev3 ignores that branch's versions of these files until you say otherwise.",

	// ── Settings sections ──
	"help.settings.agents.title": "Agents",
	"help.settings.agents.body":
		"The coding agents you launch and their presets. Each configuration is a complete launch recipe — model, mode, flags; every task picks one at start. Drag to reorder the picker.",
	"help.settings.appearance.title": "Appearance",
	"help.settings.appearance.body": "Simplified Mode, theme, language and zoom — how the app looks and feels.",
	"help.settings.tasks.title": "Tasks & Board",
	"help.settings.tasks.body":
		"Board and task behavior defaults: where a dropped card lands in its column, how tasks open, review prompts, and feature tips.",
	"help.settings.notifications.title": "Notifications",
	"help.settings.notifications.body":
		"Choose when task events get your attention and how this browser or device delivers them.",
	"help.settings.keyboard.title": "Keyboard",
	"help.settings.keyboard.body":
		"Every app-level shortcut in one place. Click the keys shown on a row and type the combo you want; if another shortcut already owns it, you are told whose it is before you take it. Each shortcut also has an optional second combo. A few stay fixed — key sequences like `g d`, the ⌘1–9 project family, the hold-to-cycle task switcher and Esc — and each says why.",
	"help.settings.terminal.title": "Terminal",
	"help.settings.terminal.body":
		"How the terminal feels: scroll speed and zoom reset. Also which terminal backend NEW tasks on this computer get — tmux (today's default) or the experimental native terminal; existing tasks are never changed. Key bindings live under Keyboard.",
	"help.settings.accounts.title": "Agent accounts",
	"help.settings.accounts.body":
		"Sign in to multiple accounts per agent (Claude Code, Codex), switch which one is active, and manage API-key profiles.",
	"help.settings.system.title": "System",
	"help.settings.system.body":
		"App-level machinery: the update channel, keeping the machine awake while agents work, quit confirmation, proxy, and developer tools.",
	"help.settings.workspace.title": "Workspace",
	"help.settings.workspace.body":
		"Where task worktrees live on disk, which external editors and apps power open-in, and your GitHub accounts.",
	"help.settings.devtools.title": "Developer tools",
	"help.settings.devtools.body": "Terminal keymap presets and the dev3 CLI installation status.",
	"help.settings.rateLimits.title": "Rate-limit tracking",
	"help.settings.rateLimits.body":
		`Show live Claude/Codex rate-limit usage in the header, and a Claude subscription's limits in chats with ${OWN_AGENT_FULL_NAME.en}, so you see a limit coming before it stalls your agents. The percent turns yellow near the cap; toggle it off if you don't want the indicator.`,
	"help.settings.pxpipe.title": "Token-saving proxy",
	"help.settings.pxpipe.body":
		"An experimental local proxy (pxpipe) that renders bulky context as images to cut input tokens — often ~2× cheaper, a little slower. Off by default; enabling it unlocks the \"Fable 5 (cost trick)\" preset.",
	"help.settings.advancedExperience.title": "Advanced Experience",
	"help.settings.advancedExperience.body":
		"Beta behaviour that earns its keep but is not finished, so each entry says whether it is on by default and you can turn it off per feature. Right-to-left reordering is the first one and ships on: terminal panes paint Hebrew and Arabic in reading order instead of reversed. It is a display-only layer on top of a terminal engine that has no right-to-left support of its own yet, so mouse selection and link hover on those lines still follow the underlying order.",

	// ── Project settings (tabs) ──
	"help.projectSettings.board.title": "Board configuration",
	"help.projectSettings.board.body":
		"Board-level setup for this project: the custom Kanban columns tasks can move through, and the labels you can tag tasks with.",
	"help.projectSettings.project.title": "Project configuration",
	"help.projectSettings.project.body":
		"Repo-wide settings: the setup / dev / cleanup scripts, the default base branch, the GitHub account, and whether AI review runs automatically.",
	"help.projectSettings.worktree.title": "Worktree configuration",
	"help.projectSettings.worktree.body":
		"How task worktrees are built from this repo — sparse-checkout paths and which extra files are copied in — so each agent gets exactly the working tree it needs.",
	"help.projectSettings.automations.title": "Automations",
	"help.projectSettings.automations.body":
		"Scheduled agent runs for this project. Create, enable, run now, or inspect the run history of each automation; every fire lands as an ordinary task on the board.",

	// ── Stats ──
	"help.stats.overview.title": "Velocity Cockpit",
	"help.stats.overview.body":
		"Read-only proof of your shipping speed. Gauges and charts re-scope with the range switch; step through past periods with the arrows. Line counts start from the day tracking shipped — no invented history.",
	"help.stats.modelConfiguration.title": "Model configuration mix",
	"help.stats.modelConfiguration.body":
		"This read-only donut shows which launch presets produced your shipped tasks. Configurations keep their full names, so Auto Opus, Sonnet, effort levels, and other modes remain distinguishable.",

	// ── Modals ──
	"help.modal.createTask.title": "Creating a task",
	"help.modal.createTask.body":
		"The description becomes the agent's prompt. Save parks the task in To Do for later; Run starts an agent on it immediately; Scratch opens a terminal where you explain the goal interactively.",
	"help.modal.launchVariants.title": "Variants",
	"help.modal.launchVariants.body":
		"N variants means N independent agents solving the same task in parallel, each in its own worktree and branch. Compare the results, keep the best one — the rest are cancelled.",
	"help.modal.addProject.title": "Add a project",
	"help.modal.addProject.body":
		"Point dev3 at a local git repo, clone a remote first, or create an Operations board — a virtual project whose tasks run agents in managed folders, without git. Switch Git workflow off to add any folder whose tasks run in it directly. Turn Auto-configure on to save the install and dev commands dev3 finds to .dev3/config.local.json.",
	"help.modal.importConversations.title": "Import conversations",
	"help.modal.importConversations.body":
		"Claude Code and Codex conversations that ran in this project's folder outside dev3 become ordinary tasks: a title, a retelling of the conversation as the description, and the `imported` label. Claude names its own conversations; a Codex one is named after the first request. Work from the last week keeps a worktree; older work lands in Completed.",
	"help.modal.spawnAgent.title": "Spawn an agent",
	"help.modal.spawnAgent.body":
		`All agents share this worktree. Terminal agents open in a pane. Choose ${OWN_AGENT_FULL_NAME.en}, for a separate chat tab.`,
	"help.modal.migrateToDev3.title": `Migrate to ${OWN_AGENT_NAME}`,
	"help.modal.migrateToDev3.body":
		`A coordinator keeps its card, worktree and terminal. ${OWN_AGENT_FULL_NAME.en}, summarizes this conversation into a chat tab, which becomes primary once the summary is ready and continues once. Stop the terminal agent yourself when you no longer need it.`,
	"help.modal.taskDetail.title": "Task details",
	"help.modal.taskDetail.body":
		"Edit everything about the task: title, description (the agent's prompt), labels, priority, and status. The terminal backend row overrides tmux/native for this task's next launch, and is locked while its terminal is live.",
	"help.modal.automation.title": "Automation",
	"help.modal.automation.body":
		"A schedule that fires an agent on a recurring cadence. Pick the cadence, timezone, prompt, and agent — each run creates an ordinary task on the board.",
	"help.modal.scheduleMessage.title": "Message the agent",
	"help.modal.scheduleMessage.body":
		"Write to the live agent outside its terminal, so nothing typed into the pane can submit it. The text autosaves as the task's draft; keep it as a note (Not now), send it now, when the agent stops, or at a later time (optionally to a chosen tmux pane).",
	"help.modal.bugHunters.title": "Bug hunters",
	"help.modal.bugHunters.body":
		"Unleash a swarm of parallel agents on this task's code, each hunting bugs from a different angle in its own worktree. Choose how many and which agent; findings come back for you to triage.",

	// ── Viewers & workspace ──
	"help.viewer.images.title": "Shared images",
	"help.viewer.images.body":
		"Screenshots and renders an agent surfaced with `dev3 show-image` or showed in a dev3 chat reply, newest first. Step through the history, download an image (also on right-click), copy its path, or reveal the original file on disk. Zoom with the buttons on the picture, + and - (0 resets), a pinch or Ctrl/⌘ + wheel, which work while annotating too; with annotating off, each double-click goes closer. Video and audio shared with `dev3 show-media` play in place: nothing starts on its own. A video gets its own transport: frame step (, and .), speed from 0.25× to 2× (< and >), and Comment (C), which pins a note to the paused moment; markers on the timeline jump back to it, and Send hands all of them to the agent with their timestamps. The Annotate strip above the picture is on by default (M switches it): on an image or a paused frame, place numbered markers — a point (P), a box (B), an ellipse (E), an arrow (A) or a free-hand outline (D, [ and ] for the line width), Shift for a square or a circle; ⌘Z (Ctrl+Z) takes back the last one — and refer to them as #1, #2 in the comment; the agent gets a copy of the picture with them drawn. A pair shared with `--vs` is one split A|B thumbnail that opens compared; V compares any two versions, and the A and B pickers above the stage are how a side changes. A 3D model opens in place too: drag turns it, a right-drag pans, the wheel or a pinch zooms, and the cube in the corner turns to a side, an edge or a corner (1 to 6 for the main views, Z to fit, 0 to reset). Above it are the surface modes and single maps; Scene holds the light and the background, Details the numbers. With Annotate on, Point pins a number to the model's surface and turns with it, while the other tools draw over the view you are in; clicking a comment brings its view back.",
	"help.viewer.artifact.title": "Artifact",
	"help.viewer.artifact.body":
		"An interactive HTML report an agent built with `dev3 show-artifact`, sandboxed and opened as a popup over the task — the same way images open. Go fullscreen, step through past artifacts, or download it as HTML (or a ZIP when it bundles images). Escape closes it.",
	"help.workspace.topics.title": "Topics",
	"help.workspace.topics.body":
		"What is still open between you and the coordinator, one card per matter. For you holds what waits on you, In progress what the coordinator still owes you, Archive what is over. A picked option answers a question; plain words only discuss it. A click on the task in a card's header opens it.",

	// ── Terminal ──
	"help.terminal.quickShell.title": "Project shell",
	"help.terminal.quickShell.body":
		"A project-level terminal with no git worktree — for quick commands that aren't a task. Nothing here is tracked on the board or tied to a branch, unlike a task terminal.",
	"help.terminal.task.title": "The agent's terminal",
	"help.terminal.task.body":
		"This is a real shell inside a tmux session, running in this task's own worktree — so what the agent types here cannot reach your other branches. The bar along the bottom is tmux: each numbered entry is a window, and the one on the right is this task's session name. The agent keeps running when you leave this screen or close the app; it is the session that owns it, not the window you are looking at. Select text to copy it — no ⌘C needed.",

	// ── Header / sidebar ──
	"help.header.utilities.title": "App utilities",
	"help.header.utilities.body":
		"App-wide tools: the coffee cup keeps your machine awake while agents run, the terminal icon manages tmux sessions, and the commit badge pulls fresh commits from the main branch.",
	"help.header.rateLimits.title": "Agent rate limits",
	"help.header.rateLimits.body":
		"Live account-wide usage of your agent's rate limit. The percent turns yellow at 80% and red at 95%, so you see a limit coming before it stalls your agents. Toggle it in Settings → Agents.",
	"help.header.tmuxSessions.title": "tmux sessions",
	"help.header.tmuxSessions.body":
		"Every tmux session dev3 is running across all tasks. Copy an attach command to open one in your own terminal, or kill a stale session to free it up.",
	"help.sidebar.activeTasks.title": "Active tasks",
	"help.sidebar.activeTasks.body":
		"Every task with a live agent, across all projects. Click to jump to it; hover for a live terminal preview.",

	// ── Form fields ──
	"help.field.taskBranch.title": "Why this branch?",
	"help.field.taskBranch.body":
		"New tasks start from the project's currently checked-out branch when it isn't the base branch — so small tasks stack onto a big feature you're building. Clear the field to fall back to the project's default base branch.",
	"help.field.streamerMode.title": "Hide private info on stream",
	"help.field.streamerMode.body":
		"When on, identity-bearing values — account emails and names, organizations, home-folder paths, tunnel URLs, and the remote-access QR code — are blurred across the UI. Terminal content is NOT masked: panes print whatever agents output. Toggle it quickly from the ⇧⌘P command palette.",
	"help.header.agentTraffic.title": "Agent traffic: see your agents communicate",
	"help.header.agentTraffic.body": "Select the purple message icon to open live traffic, or press ⇧⌘M. It starts with the last 24 hours; the badge counts unread messages.",
	"help.traffic.log.title": "Explore live agent traffic",
	"help.traffic.log.body": "Pick a presentation on the left: Experiment 2 draws task cards wired to whoever they messaged, Experiment 1 flies you around a 3D orbit. Select a task or message to inspect its delivery status; double-click a task to open it. The timeline filters messages; task columns remain current.",
	"help.header.memory.title": "The memory pill shows what is LEFT",
	"help.header.memory.body": `The number is free memory, not used — hover it to see who actually took the rest. The app itself, the engine of ${OWN_AGENT_FULL_NAME.en}, and each task have their own line, next to whatever else is running.`,
	"help.header.systemLoad.title": "The CPU and disk pills mean it is getting tight",
	"help.header.systemLoad.body": "They appear only while CPU load or free disk space crosses your levels (Settings → System), then disappear. Hover one to see who is using it.",
	"help.header.connectionQuality.title": "How slow this connection is",
	"help.header.connectionQuality.body":
		"Only when you view dev3 from another device: the round trip of a real request over the same connection the app uses. It appears here once the link stops being quick, and otherwise waits in this menu. Hover it to see how much of the wait was spent on your computer versus on the network.",
	"help.sidebar.scope.title": "Which project the list covers",
	"help.sidebar.scope.body":
		"Three glyphs, three sizes of list. The folder shows only this project's tasks. The ring shows every project in the same space, and is struck through when this project is in none of them. The globe shows every task on the machine, which is how you find work you left running somewhere else.",
	"help.sidebar.view.title": "How this list is shown",
	"help.sidebar.view.body":
		"View holds the options of this list. \"Nest child tasks\" puts a task under the task that created it. The family stays in the tier of its most urgent member, so a child that needs you is never buried, and the arrow line under a parent folds its children. If the parent is finished or filtered out, the child goes under the nearest listed ancestor. \"Show hidden tasks\" brings back the tasks you hid, hibernated tasks and tasks with no agent, dimmed and marked. A hidden task keeps working, keeps notifying and stays on the board; a red dot on View means one of them is asking for you. The funnel's is:hidden and is:hibernated tokens do the same from the filter.",
	"help.tips.card.title": "Did you know?",
	"help.tips.card.body":
		"One short pointer at a time towards something dev3 does that no button on screen announces — a shortcut, a drag, a CLI command. Dismiss it and it never returns; there is a switch in Settings if you would rather have none of them.",
} as const;

export default help;
