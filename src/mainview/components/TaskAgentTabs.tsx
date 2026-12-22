import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type KeyboardEvent } from "react";
import type { HarnessChat } from "../../shared/harness-chats";
import { mainPaneEntry } from "../../shared/main-pane-entry";
import type { Task } from "../../shared/types";
import { confirm } from "../confirm";
import { focusHarnessChat, hideTaskTerminal, reopenTaskTerminal } from "../harness/chat-selection";
import { TOUCH_TARGET } from "../harness/touch-target";
import { useTaskPaneState } from "../hooks/useTaskPaneState";
import { fetchPaneState } from "../pane-state-bus";
import { useT } from "../i18n";
import { api } from "../rpc";
import type { AppAction } from "../state";
import { requestTaskTerminalFocus } from "../terminal-focus-request";
import { isTouchPrimary } from "../utils/platform";
import { toast } from "../toast";
import Tooltip from "./Tooltip";

interface TaskAgentTabsProps {
	task: Task;
	chats: HarnessChat[];
	selected: HarnessChat | undefined;
	/** The chat that took over from the terminal; the terminal tab is then optional. */
	primary?: HarnessChat;
	terminal?: "shown" | "hidden" | "ended";
	dispatch: Dispatch<AppAction>;
}

const ACTION = `shrink-0 rounded-md px-2 py-1 text-xs font-medium transition-[color,background-color,transform] duration-150 motion-safe:active:scale-[0.96] disabled:opacity-50 ${TOUCH_TARGET}`;

export function agentTabId(taskId: string, id?: string): string {
	return `agent-tab-${taskId}-${id ?? "terminal"}`;
}

export function TaskAgentTabs({ task, chats, selected, primary: chatPrimary, terminal = "shown", dispatch }: TaskAgentTabsProps) {
	const t = useT();
	const list = useRef<HTMLDivElement>(null);
	const [pending, setPending] = useState(false);
	const [stopSent, setStopSent] = useState(false);
	const ids = { projectId: task.projectId, taskId: task.id };
	const main = mainPaneEntry(task.sessionState?.panes ?? []);
	const agentPanes = useTaskPaneState(task.id)?.agentPanes;
	const active = selected?.id ?? null;
	const primary = task.primaryChatId ?? null;
	const paneId = !task.hibernated && !main?.parked && (!primary || agentPanes?.some((pane) => pane.paneId === main?.paneId)) ? main?.paneId : null;
	// Nothing to promote or stop in a sleeping task: the host refuses both.
	const canPromote = !task.hibernated && active !== primary && (!!selected || !!paneId);
	// Numbers follow creation order; the primary leads, and a terminal that was replaced goes last.
	const chatTabs = chats.map(({ id }, index) => ({ id: id as string | null, name: t("harness.chatTab", { number: String(index + 1) }) }));
	const terminalTabs = terminal === "shown" ? [{ id: null as string | null, name: t("harness.terminalTab") }] : [];
	const tabs = chatPrimary
		? [...chatTabs.filter(({ id }) => id === chatPrimary.id), ...chatTabs.filter(({ id }) => id !== chatPrimary.id), ...terminalTabs]
		: [...terminalTabs, ...chatTabs];

	useEffect(() => {
		if (primary && !active) void fetchPaneState(task.id).catch(() => {});
	}, [task.id, primary, active]);

	// The process exits asynchronously. A narrow header may have no pane controls polling for it.
	useEffect(() => {
		if (!stopSent) return;
		const timer = setTimeout(() => {
			void fetchPaneState(task.id).catch(() => {});
			setStopSent(false);
		}, 2100);
		return () => clearTimeout(timer);
	}, [stopSent, task.id]);

	useLayoutEffect(() => {
		list.current?.querySelector('[aria-selected=true]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
	}, [active]);

	function navigate(event: KeyboardEvent, index: number) {
		const last = tabs.length - 1;
		const target = { ArrowLeft: index === 0 ? last : index - 1, ArrowRight: index === last ? 0 : index + 1, Home: 0, End: last }[event.key];
		if (target == null) return;
		event.preventDefault();
		const id = tabs[target].id;
		focusHarnessChat(task.id, id);
		document.getElementById(agentTabId(task.id, id ?? undefined))?.focus();
	}

	async function promote() {
		setPending(true);
		try {
			const updated = await api.request.setPrimaryChat({ ...ids, chatId: active });
			dispatch({ type: "updateTask", task: updated });
		} catch (error) {
			toast.error(t("harness.primaryFailed", { error: String(error) }), { taskId: task.id });
		} finally {
			setPending(false);
		}
	}

	function hideTerminal() {
		if (!chatPrimary) return;
		hideTaskTerminal(task.id, chatPrimary.id);
		document.getElementById(agentTabId(task.id, chatPrimary.id))?.focus();
	}

	function showTerminal() {
		if (!chatPrimary) return;
		reopenTaskTerminal(task.id, chatPrimary.id);
		requestTaskTerminalFocus(task.id, { currentPane: true });
	}

	async function stop() {
		if (!paneId || !await confirm({
			title: t("harness.stopFormerTitle"),
			message: t("harness.stopFormerBody"),
			confirmLabel: t("harness.stopFormer"),
			danger: true,
		})) return;
		setPending(true);
		try {
			await api.request.stopFormerPrimary({ ...ids, paneId });
			setStopSent(true);
		} catch (error) {
			toast.error(t("harness.stopFormerFailed", { error: String(error) }), { taskId: task.id });
		} finally {
			setPending(false);
		}
	}

	return (
		<div className="flex min-w-0 shrink-0 flex-wrap items-center justify-end gap-1 border-b border-edge bg-glass-panel px-2">
			<div ref={list} className="flex min-w-28 flex-1 gap-1 overflow-x-auto px-1" role="tablist" aria-label={t("harness.agentTabs")}>
				{tabs.map(({ id, name }, index) => (
					<button
						type="button"
						role="tab"
						key={id ?? "terminal"}
						id={agentTabId(task.id, id ?? undefined)}
						aria-controls={`${agentTabId(task.id, id ?? undefined)}-panel`}
						aria-selected={active === id}
						tabIndex={active === id ? 0 : -1}
						className={`my-1 flex shrink-0 items-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${TOUCH_TARGET} ${active === id ? "bg-accent/15 text-accent-emphasis" : "text-fg-2 hover:bg-raised-hover hover:text-fg"}`}
						onKeyDown={(event) => navigate(event, index)}
						onClick={(event) => {
							focusHarnessChat(task.id, id);
							if (!event.detail) return;
							if (!id) requestTaskTerminalFocus(task.id, { currentPane: true });
							else if (!isTouchPrimary()) {
								event.currentTarget.blur();
								if (id === active) document.getElementById(`${agentTabId(task.id, id)}-panel`)?.querySelector<HTMLElement>('[data-testid="harness-composer-input"]')?.focus();
							}
						}}
					>
						{name}
						{id === primary && (id || paneId) && <span className="rounded bg-elevated px-1.5 py-0.5 text-micro font-medium text-fg-2">{t("harness.primaryChat")}</span>}
					</button>
				))}
			</div>
			{chatPrimary && terminal !== "shown" && (
				<Tooltip content={t("harness.showTerminal")} detail={t("harness.showTerminalHint")}>
					<button type="button" className={`${ACTION} text-fg-2 hover:bg-raised-hover hover:text-fg`} onClick={showTerminal}>
						{t("harness.showTerminal")}
					</button>
				</Tooltip>
			)}
			{!selected && chatPrimary && (
				<Tooltip content={t("harness.hideTerminal")} detail={t("harness.hideTerminalHint")}>
					<button type="button" className={`${ACTION} text-fg-2 hover:bg-raised-hover hover:text-fg`} onClick={hideTerminal}>
						{t("harness.hideTerminal")}
					</button>
				</Tooltip>
			)}
			{!selected && primary && paneId && (
				<button type="button" disabled={pending || stopSent} className={`${ACTION} text-danger hover:bg-danger/10`} onClick={() => void stop()}>
					{t("harness.stopFormer")}
				</button>
			)}
			{canPromote && (
				<Tooltip content={t("harness.makePrimary")} detail={t("harness.makePrimaryHint")}>
					<button type="button" disabled={pending || (!selected && stopSent)} className={`${ACTION} text-accent-emphasis hover:bg-accent/10`} onClick={() => void promote()}>
						{t("harness.makePrimary")}
					</button>
				</Tooltip>
			)}
		</div>
	);
}
