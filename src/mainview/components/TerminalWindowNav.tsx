import type { ReactNode } from "react";
import type { TmuxWindowEntry } from "../../shared/types";
import { useT } from "../i18n";
import { orderWindows, useTmuxWindows } from "../hooks/useTmuxWindows";
import { requestTaskTerminalFocus } from "../terminal-focus-request";
import { useRememberTmuxSideBySide } from "../terminal-width";
import { openTmuxWindow } from "../terminal-window-nav";
import { NewWindowButton, useWindowTabStrip, windowName, WindowTab, WindowTabMenu } from "./window-tabs";

/**
 * Desktop navigator for a task's tmux WINDOWS (full-terminal workspaces inside
 * the task's one session; panes are the splits inside a window): a tab row above
 * the terminal, always shown so the place never moves. It lists every window,
 * which one you are in, the agent's home window (✦, always first), and which
 * background windows printed something since you last looked. The terminal child
 * keeps its tree position, so the row appearing never remounts the terminal.
 */
export default function TerminalWindowNav({
	taskId,
	agentWorking = false,
	agentWaiting = false,
	taskTitle,
	enabled = true,
	workspaceTabs = false,
	toolbarEnd,
	children,
}: {
	taskId: string;
	/** An agent is working on the task right now (see `isTaskWorking`). */
	agentWorking?: boolean;
	/** The task waits on the user and an agent is there to wait. */
	agentWaiting?: boolean;
	taskTitle?: string;
	/** False while the terminal has no session yet — nothing to list, no polling. */
	enabled?: boolean;
	/** The workspace's tab row lists the windows: draw no bar and read nothing. */
	workspaceTabs?: boolean;
	/** Rendered at the right end of the tab row. */
	toolbarEnd?: ReactNode;
	children: ReactNode;
}) {
	const t = useT();
	const { windows: listed, unseen, arrived, navigate } = useTmuxWindows(taskId, enabled && !workspaceTabs);
	const windows = orderWindows(listed);
	const visible = !workspaceTabs && windows.length > 0;
	useRememberTmuxSideBySide(taskId, windows);

	const select = (w: TmuxWindowEntry) => {
		// The first click of a double-click switches; its late focus must not steal the rename field.
		void navigate({ windowId: w.windowId }).then(() => {
			if (!document.activeElement?.closest("[data-window-rename]")) requestTaskTerminalFocus(taskId);
		});
	};

	return (
		<div className="flex-1 min-h-0 min-w-0 flex flex-col">
			{visible && (
				<WindowTabs
					taskId={taskId}
					windows={windows}
					unseen={unseen}
					agentWorking={agentWorking}
					agentWaiting={agentWaiting}
					onSelect={select}
					onNew={() => void openTmuxWindow(taskId).then(() => requestTaskTerminalFocus(taskId))}
					homeTitle={taskTitle}
					toolbarEnd={toolbarEnd}
				/>
			)}
			<div className="relative flex-1 min-h-0 min-w-0 flex flex-col">{children}</div>
			{!workspaceTabs && (
				<div role="status" aria-live="polite" className="sr-only">
					{visible && arrived ? t("windowNav.arrived", { name: windowName(arrived, t, arrived.home ? taskTitle : undefined) }) : ""}
				</div>
			)}
		</div>
	);
}

function WindowTabs({
	taskId,
	windows,
	unseen,
	agentWorking,
	agentWaiting,
	onSelect,
	onNew,
	homeTitle,
	toolbarEnd,
}: {
	taskId: string;
	windows: TmuxWindowEntry[];
	unseen: ReadonlySet<string>;
	agentWorking: boolean;
	agentWaiting: boolean;
	onSelect: (w: TmuxWindowEntry) => void;
	onNew: () => void;
	homeTitle?: string;
	toolbarEnd?: ReactNode;
}) {
	const t = useT();
	// tmux never closes a lone window here, so it gets no ×.
	const strip = useWindowTabStrip({ taskId, windows, closable: windows.length > 1, selected: windows.find((w) => w.active)?.windowId });

	return (
		<div data-window-nav="" className="flex-shrink-0 flex items-center gap-1 px-2 py-1 overflow-x-auto overflow-y-hidden bg-glass-panel border-b border-edge window-nav-scroll">
			<div
				ref={strip.listRef}
				role="tablist"
				aria-label={t("windowPager.role")}
				aria-orientation="horizontal"
				onKeyDown={strip.onKeyDown}
				className="flex items-center gap-1"
			>
				{windows.map((w) => (
					<WindowTab
						key={w.windowId}
						strip={strip}
						window={w}
						unseen={unseen.has(w.windowId)}
						title={w.home ? homeTitle : undefined}
						home={w.home}
						agentWorking={agentWorking}
						agentWaiting={agentWaiting}
						onSelect={onSelect}
					/>
				))}
				<WindowTabMenu strip={strip} onSelect={onSelect} />
			</div>
			<NewWindowButton onClick={onNew} />
			{toolbarEnd}
		</div>
	);
}
