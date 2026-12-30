import { OWN_AGENT_FULL_NAME } from "../../../../shared/own-agent-name";

// Rich tooltip details (`ttip.*`) — the second, explanatory tier of the
// Tooltip primitive. The first line (content) says WHAT the control is; these
// strings explain WHY it exists and what happens when you use it.
export const tooltips = {
	// Global header
	"ttip.header.navBack":
		"Navigation history works like a browser — every board, task and settings screen you visit becomes a step you can walk back through.",
	"ttip.header.navForward": "Return to the screen you just went back from. The history stack keeps your recent screens in order.",
	"ttip.header.switchProject": "Jump straight to another project's board without going through the dashboard.",
	"ttip.header.switchVariant": "This task runs several variants — jump to another attempt without leaving the screen (also \u21e7\u2318[ / \u21e7\u2318]).",
	"ttip.header.updateReady": "A new version is downloaded and ready. Click to restart the app and apply it.",
	"ttip.header.quickShell":
		"A throwaway terminal for quick one-off commands. It runs as a scratch task in the Operations board, so nothing touches your project worktrees.",
	"ttip.header.projectTerminal": "A terminal in this project's root folder — the main working tree, not a task worktree.",
	"ttip.header.remoteAccess":
		"Serve this app to your phone or another browser through a secure tunnel. Watch agents and answer their questions from anywhere.",
	"ttip.header.stats": "Tasks completed, lines changed and agent velocity over time — per project and overall.",
	"ttip.header.github": "Open this project's GitHub repository in your browser.",
	"ttip.header.reportBug": "Something in dev-3.0 misbehaves? File a GitHub issue right from here.",
	"ttip.header.changelog": "What's new in dev-3.0 — features and fixes grouped by release day.",
	"ttip.header.moreActions": "Actions that don't fit the toolbar at this window width live here.",
	"ttip.header.tmuxSessions": "Long-running dev3 tmux sessions on this machine. Click to view, attach or kill them.",
	"ttip.header.projectSettings":
		"Everything project-level: lifecycle scripts, base branch, port allocation, custom columns, AI review.",
	"ttip.header.globalSettings": "App-wide preferences: agents, appearance, behavior, language and integrations.",
	"ttip.header.helpMode":
		"Turns on help mode: every zone of the current screen gets an (i) badge — click one to learn what that area does and how to use it.",

	// Task card
	"ttip.task.openPR": "Shows the pull request state at a glance — open, merged or closed. Click to view it on GitHub.",
	"ttip.task.reviewedPr": "The pull request this task reviews. Click to open it on GitHub.",
	"ttip.task.ci": "Live CI status of this task's pull request. Click to open the checks on GitHub.",
	"ttip.task.review": "Review state of the pull request — approved, changes requested, or still waiting for a reviewer.",
	"ttip.task.showDescription": "Read the full task description without opening the task.",
	"ttip.task.nativeBackendMark": "This task's terminal runs on the native backend instead of tmux. It says nothing about whether a terminal is running right now.",
	"ttip.task.foreignCodeMark": "This task is about code you did not write, so dev3 ignores this branch's own setup, dev and cleanup scripts, its env vars and its agent trust, and uses the project's own config instead. Nothing here is read-only — you can still edit, commit and push.",
	"ttip.infoPanel.diffExecConfig": "dev3 or your agent runs commands from this file by itself. Read the commands, not just the diff.",
	"ttip.task.cancel":
		"Stops the agent and removes the task's worktree (after the cleanup script runs). The card moves to Cancelled.",
	"ttip.task.delete": "Removes this cancelled task from the board for good.",
	"ttip.task.watch":
		"This changes only this task. To watch every new task automatically, turn on the \"Watch tasks by default\" setting.",
	"ttip.task.manualCompletion":
		"Who decides this task is finished: dev3 suggests it after a merge, you complete it yourself, or the agent completes it with no approval dialog. Click to choose.",
	"ttip.task.siblings":
		"Open the sibling overview to compare variant titles and statuses, then jump to any live variant.",
	"ttip.task.devOpen":
		"The task's dev server is up on {ports}. Opens the lowest one in your browser.",
	"ttip.task.devStarting":
		"The dev server launched but nothing is listening yet.",
	"ttip.task.devConflict":
		"Another process already holds {ports}. The dev script will fail to bind until it is freed.",
	"ttip.task.devStop":
		"Kills the dev server for this task. Nothing is lost — it restarts in one click.",
	"ttip.task.ports":
		"Network ports allocated to this task. Every task gets its own ports, so parallel dev servers never collide.",
	"ttip.task.run": "Creates the git worktree, opens the terminal and launches the agent on this task.",
	"ttip.task.addVariant":
		"Launches one more agent on the same task in its own worktree. Variants explore independently — compare the results and keep the best.",

	// Task info panel
	"ttip.infoPanel.includeTests":
		"When off, test files are excluded from the diff view and the +/− counters — you see the production-code footprint only.",
	"ttip.infoPanel.changesSummaryUncommitted": "The +/− numbers count lines not committed yet: staged, unstaged and new files. Ahead / behind counts commits against {branch}. The file counter above counts committed work only.",
	"ttip.infoPanel.changesSummaryUncommittedOnly": "The +/− numbers count lines not committed yet: staged, unstaged and new files. No commits on this branch yet.",
	"ttip.infoPanel.changesSummaryBranch": "Ahead / behind counts commits against {branch}. The working tree is clean, so this opens the committed branch diff.",
	"ttip.infoPanel.showDiff": "This file's committed changes on the branch, compared against the base branch.",
	"ttip.infoPanel.spawnAgent":
		`All agents share this worktree. Terminal agents open in a pane. Choose ${OWN_AGENT_FULL_NAME.en}, for a separate chat tab.`,
	"ttip.infoPanel.spawnAgentDev3":
		`All agents share this worktree. Terminal agents open in a terminal tab beside ${OWN_AGENT_FULL_NAME.en}, which stays primary.`,
	"ttip.infoPanel.bugHunters":
		"Launches several read-only agents that comb this worktree for bugs in parallel and report what they find. They cannot modify files.",
	"ttip.infoPanel.worktreeConfig": "Per-task overrides for how this worktree is set up.",
	"ttip.infoPanel.copyBranch": "The bar clamps long branch names — click to copy the full name to the clipboard.",
	"ttip.infoPanel.copyPath": "Copies the absolute path of this task's git worktree — paste it into any terminal or editor.",
	"ttip.infoPanel.actions": "All task actions in one sheet: git, scripts, dev server, open-in and more.",
	"ttip.infoPanel.fullScreen": "The terminal takes over the whole window. Press again to come back. Shortcuts: {shortcuts}.",
	"ttip.infoPanel.expand": "Opens the full info panel: git actions, scripts, dev server and runtime controls.",
	"ttip.infoPanel.collapse": "Shrinks the info panel back to a single compact row.",
	"ttip.infoPanel.showPanel": "Brings the Active Tasks panel back next to the terminal.",

	// Active tasks sidebar
	"ttip.sidebar.scopeProject": "Show active tasks from this project only.",
	"ttip.sidebar.view": "Choose how this list is shown.",
	"ttip.sidebar.scopeGlobal": "Show active tasks from every project — cards get a project badge.",
	"ttip.sidebar.scopeSpace": "Tasks from every project sharing a space with this one.",
	"ttip.sidebar.scopeSpaceDisabled": "This project is in no space, so there is nothing wider to show. Add it to one in Project Settings, or with the Spaces… button on its Dashboard row.",
	"ttip.sidebar.hide": "The terminal takes the full width. Bring the panel back with the same icon at the top right of the task toolbar.",
	"ttip.filter.funnel": "Filter the list by priority, status, labels or agent. Checked values become tokens in the search field.",

	// tmux pane controls
	"ttip.tmux.splitH": "tmux: splits the current pane in two, stacked — the new pane opens below the active one.",
	"ttip.tmux.splitV":
		"tmux: splits the current pane in two, side by side. Run a shell, a log tail or a second tool next to the agent.",
	"ttip.tmux.nextLayout": "Keeps the main agent on the left half and cycles how the other panes are arranged on the right: rows, columns, grid.",
	"ttip.tmux.zoom":
		"tmux: temporarily maximizes the active pane to the whole window. Press again to restore the layout — nothing is closed.",
	"ttip.tmux.closePane":
		"tmux: closes a pane and terminates whatever runs inside. A picker opens first, so you choose exactly which pane dies.",
	"ttip.tmux.closeWindow":
		"tmux: closes the window (tab) you are looking at and everything running in it. The other windows stay; the last one can't be closed.",

	// Git bar
	"ttip.infoPanel.branchChip":
		"The task's git branch. Click for the full name plus one-click copies: the branch, the worktree path, and a ready checkout command.",
	"ttip.git.commit":
		"Hands the commit to the agent in the task terminal: it reviews the changes, stages them and writes the message. Nothing is pushed.",
	"ttip.git.rebase": "Replays this task's commits on top of the latest base branch. Keeps the diff honest and surfaces conflicts early.",
	"ttip.git.push": "Publishes the task branch to the remote. The first push creates the remote branch.",
	"ttip.git.createPR": "Opens a pull request from this task's branch. The card badge then tracks its CI and review state.",
	"ttip.git.autoMerge": "GitHub merges the pull request automatically once checks pass and required reviews are in.",
	"ttip.git.merge": "Merges this task's branch into the base branch.",
	"ttip.git.refresh": "Re-checks the branch right now: ahead/behind counts, PR, CI and review state.",

	// Open in / files
	"ttip.openIn.menu": "Open this task's worktree in your editor, terminal, file manager or on GitHub.",
	"ttip.openIn.fileBrowser": "Show the worktree files in a side panel. Pin it or let it auto-hide.",

	// Scripts / dev server / ports / images
	"ttip.scripts.run": "Runs a package.json script or Makefile target from this worktree in a tmux pane, so you watch the output live.",
	"ttip.scripts.runHeadless": "Runs a package.json script or Makefile target from this worktree in the background; its output shows in the Output tab.",
	"ttip.devServer":
		"Starts the project's dev script in its own tmux window, on ports allocated to this task — parallel tasks never fight over a port.",
	"ttip.devServerHeadless": "Starts the project's dev script in the background, on ports allocated to this task; its output shows in the Output tab.",
	"ttip.devServerRemoteWarning":
		"Remote mode: the dev server is tuned for local use and is still experimental here — it may fail to start or behave oddly over the tunnel. Use at your own risk while we keep polishing it.",
	"ttip.sharedImages": "Screenshots, QA captures and diagrams the agent shared with you for this task. Click to view them.",
	"ttip.sharedArtifacts": "Interactive HTML reports the agent shared for this task. Click to open the artifact workspace.",
	"ttip.ports.copyUrl": "Copies the public tunnel URL for this port — share it or open it on another device.",
	"ttip.ports.section": "Ports this task listens on: open them in the browser or expose them through the remote tunnel.",
	"ttip.ports.remoteWarning":
		"Beta over remote: port tunnels are still flaky through the browser transport — exposing or reaching a port may fail or drop. Use at your own risk while we keep polishing it.",
};
