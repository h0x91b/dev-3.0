import type { KeyboardEvent } from "react";
import type { Task } from "../../shared/types";
import { focusHarnessChat } from "../harness/chat-selection";
import { TOUCH_TARGET } from "../harness/touch-target";
import { useT } from "../i18n";
import { requestTaskTerminalFocus } from "../terminal-focus-request";
import { agentTabId } from "./TaskAgentTabs";

/** The conversation's tab id: a dev3 task has no chat id, so it takes a fixed one. */
export const DEV3_CONVERSATION_TAB = "dev3";

interface Dev3TaskTabsProps {
	task: Task;
	/** The Terminal tab is on screen. */
	terminalSelected: boolean;
}

/**
 * A dev3 task that terminal agents joined: its own conversation, always primary, then their Terminal.
 * Picking a tab is a view choice only; nothing here changes who answers for the task.
 */
export function Dev3TaskTabs({ task, terminalSelected }: Dev3TaskTabsProps) {
	const t = useT();
	const tabs = [
		{ id: DEV3_CONVERSATION_TAB, name: t("harness.dev3Tab"), terminal: false },
		{ id: undefined, name: t("harness.terminalTab"), terminal: true },
	];

	function select(terminal: boolean) {
		// The conversation is what a dev3 task shows with no choice: picking it clears the terminal choice.
		focusHarnessChat(task.id, terminal ? null : DEV3_CONVERSATION_TAB);
	}

	function navigate(event: KeyboardEvent, index: number) {
		const target = { ArrowLeft: 1 - index, ArrowRight: 1 - index, Home: 0, End: 1 }[event.key];
		if (target == null) return;
		event.preventDefault();
		select(tabs[target].terminal);
		document.getElementById(agentTabId(task.id, tabs[target].id))?.focus();
	}

	return (
		<div className="flex min-w-0 shrink-0 items-center gap-1 border-b border-edge bg-glass-panel px-2">
			<div className="flex min-w-28 flex-1 gap-1 overflow-x-auto px-1" role="tablist" aria-label={t("harness.agentTabs")}>
				{tabs.map(({ id, name, terminal }, index) => {
					const active = terminal === terminalSelected;
					return (
						<button
							type="button"
							role="tab"
							key={id ?? "terminal"}
							id={agentTabId(task.id, id)}
							aria-controls={`${agentTabId(task.id, id)}-panel`}
							aria-selected={active}
							tabIndex={active ? 0 : -1}
							className={`my-1 flex shrink-0 items-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${TOUCH_TARGET} ${active ? "bg-accent/15 text-accent-emphasis" : "text-fg-2 hover:bg-raised-hover hover:text-fg"}`}
							onKeyDown={(event) => navigate(event, index)}
							onClick={(event) => {
								select(terminal);
								if (event.detail && terminal) requestTaskTerminalFocus(task.id, { currentPane: true });
							}}
						>
							{name}
							{!terminal && <span className="rounded bg-elevated px-1.5 py-0.5 text-micro font-medium text-fg-2">{t("harness.primaryChat")}</span>}
						</button>
					);
				})}
			</div>
		</div>
	);
}
