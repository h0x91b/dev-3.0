import { Fragment, useEffect, useLayoutEffect, useRef, useState, type Dispatch, type MouseEvent } from "react";
import { hasUserTerminal, isDev3Variant, terminalIsNative } from "../../shared/dev3-agent";
import { harnessChatNumbers, harnessConversationKey, type HarnessChat } from "../../shared/harness-chats";
import { mainPaneEntry } from "../../shared/main-pane-entry";
import { isTaskAgentless, isTaskWorking, type Task, type TmuxWindowEntry } from "../../shared/types";
import { confirm } from "../confirm";
import { clearTaskTerminalEnded, focusHarnessChat } from "../harness/chat-selection";
import { holdsUnsentInput } from "../harness/unsent-drafts";
import { TOUCH_TARGET } from "../harness/touch-target";
import { useAgents } from "../hooks/useAgents";
import { useTaskPaneState } from "../hooks/useTaskPaneState";
import { useTmuxWindows } from "../hooks/useTmuxWindows";
import { fetchPaneState, subscribePaneState } from "../pane-state-bus";
import { useT } from "../i18n";
import { api } from "../rpc";
import type { AppAction } from "../state";
import { requestTaskTerminalFocus } from "../terminal-focus-request";
import { useRememberTmuxSideBySide } from "../terminal-width";
import { closeTmuxWindow, openTmuxWindow } from "../terminal-window-nav";
import { isTouchPrimary } from "../utils/platform";
import { toast } from "../toast";
import { Dev3EyeGlyph } from "./agent-launcher-icons";
import Tooltip from "./Tooltip";
import { NewWindowButton, TAB_BADGE, tabClass, TabCloseButton, useWindowTabStrip, windowName, WindowTab, WindowTabMenu } from "./window-tabs";

/** The conversation's tab id: a dev3 task has no chat id, so it takes a fixed one. */
export const DEV3_CONVERSATION_TAB = "dev3";

interface TaskTabsProps {
	task: Task;
	/** The dev3 chats in creation order. A dev3 task has none: its own conversation is the one chat tab. */
	chats?: HarnessChat[];
	/** The chat tab on screen; null while the terminal is. */
	chatId: string | null;
	/** The chat that took over from the terminal. */
	primary?: HarnessChat;
	/** The terminal that chat replaced has ended. */
	ended: boolean;
	/** Whether the row is drawn: one conversation alone has nothing to switch to. */
	onShown: (shown: boolean) => void;
	dispatch: Dispatch<AppAction>;
	/** Takes the element at the row's right end where the terminal on screen puts its toolbar. */
	onToolbarSlot: (slot: HTMLElement | null) => void;
	/** The session's active window, whichever tab is on screen. */
	onActiveWindow: (windowId: string | null) => void;
}

const ACTION = `shrink-0 rounded-md px-2 py-1 text-xs font-medium transition-[color,background-color,transform] duration-150 motion-safe:active:scale-[0.96] disabled:opacity-50 ${TOUCH_TARGET}`;
const ROUND_TOUCH_TARGET = `${TOUCH_TARGET} max-sm:min-w-[44px] [@media(pointer:coarse)]:min-w-[44px]`;

/** Also the id of the terminal's tab (no `id`): the selected window's, or the one "Terminal" tab. */
export function agentTabId(taskId: string, id?: string): string {
	return `agent-tab-${taskId}-${id ?? "terminal"}`;
}

/**
 * The one tab row of a task that has dev3 chats and a terminal: chats and tmux windows as siblings,
 * the group that leads the task first. It owns the window poll, so a poll re-renders only the row. A chat alone
 * gets no row; the poll goes on, so a terminal that opens elsewhere brings the row back.
 */
export function TaskTabs({ task, chats = [], chatId, primary, ended, onShown, dispatch, onToolbarSlot, onActiveWindow }: TaskTabsProps) {
	const t = useT();
	const agents = useAgents();
	const [pending, setPending] = useState(false);
	const [stopSent, setStopSent] = useState(false);
	const [closing, setClosing] = useState<string | null>(null);
	const ids = { projectId: task.projectId, taskId: task.id };
	const dev3 = isDev3Variant(task);
	const chatLeads = dev3 || !!primary;
	const asleep = task.hibernated === true;
	const native = terminalIsNative(task);
	const hasWindows = !native && !asleep;
	const terminalOnScreen = chatId === null;

	const panes = task.sessionState?.panes ?? [];
	const tmux = useTmuxWindows(task.id, hasWindows, { viewing: terminalOnScreen, quietHome: false });
	useRememberTmuxSideBySide(task.id, tmux.windows);
	const windows = ended || asleep ? [] : tmux.windows.map((w) => ({ ...w, active: terminalOnScreen && w.active }));
	const sessionGone = hasWindows && tmux.loaded && tmux.windows.length === 0;
	const paneState = useTaskPaneState(task.id);
	// A chat took over: its terminal is offered once it is known to run, or asleep while it holds agents to wake.
	const secondaryRuns = asleep ? panes.some((pane) => !pane.parked) : native && !!paneState && !paneState.sessionAbsent;
	// The one "Terminal" tab: no windows to list.
	const singleTab = windows.length === 0 && (!primary || (!ended && (terminalOnScreen || secondaryRuns)));
	const canOpenWindow = hasWindows && (!!primary || !sessionGone);

	const agentNames = (held: typeof panes) => [...new Set(held.flatMap((pane) => agents.find((agent) => agent.id === pane.agentId)?.name ?? []))].join(" + ");
	const windowTitle = (w: TmuxWindowEntry) => agentNames(panes.filter((pane) => !pane.parked && !!pane.paneId && w.paneIds.includes(pane.paneId)));
	// Before the first read the single tab already carries the name its window will have.
	const singleName = (hasWindows && !tmux.loaded && agentNames(panes.filter((pane) => !pane.window && !pane.parked))) || t("harness.terminalTab");

	const main = mainPaneEntry(panes);
	// Not `home`, which follows the agent pane last focused: the terminal's actions act on the main pane.
	const isMainWindow = (w: TmuxWindowEntry) => !!main?.paneId && !main.parked && w.paneIds.includes(main.paneId);
	const agentPanes = paneState?.agentPanes;
	const primaryId = task.primaryChatId ?? null;
	const paneId = !dev3 && !asleep && !main?.parked && (!primaryId || agentPanes?.some((pane) => pane.paneId === main?.paneId)) ? main?.paneId : null;
	const terminalBadge = !primaryId && paneId ? t("harness.primaryChat") : undefined;
	// The terminal's actions work on its main pane, so they need its window (or the single tab) on screen.
	const mainOnScreen = terminalOnScreen && (singleTab || windows.some((w) => w.active && isMainWindow(w)));
	const canStop = mainOnScreen && !!primaryId && !!paneId;
	// Nothing to promote or stop in a sleeping task: the host refuses both.
	const canPromote = !dev3 && !asleep && (terminalOnScreen ? canStop : chatId !== primaryId);

	// Chat numbers follow creation order; the primary leads.
	const numbers = harnessChatNumbers(chats);
	const numbered = dev3
		? [{ id: DEV3_CONVERSATION_TAB, name: t("harness.dev3Tab") }]
		: chats.map(({ id }) => ({ id, name: t("harness.chatTab", { number: String(numbers.get(id)) }) }));
	const chatTabs = primary ? [...numbered.filter(({ id }) => id === primary.id), ...numbered.filter(({ id }) => id !== primary.id)] : numbered;

	const shown = chatTabs.length + windows.length + (singleTab ? 1 : 0) > 1;
	useLayoutEffect(() => {
		onShown(shown);
		return () => onShown(false);
	}, [onShown, shown]);

	const activeWindowId = tmux.active?.windowId;
	useEffect(() => {
		onActiveWindow(activeWindowId ?? null);
		// The workspace outlives this row: the next task must not start with this one's window.
		return () => onActiveWindow(null);
	}, [onActiveWindow, activeWindowId]);
	const strip = useWindowTabStrip({
		taskId: task.id,
		windows,
		closable: windows.length > 1 || chatLeads,
		selected: chatId ?? activeWindowId,
	});

	// Read again when the task record changes: an automatic agent exit says so only through its task note.
	useEffect(() => {
		if (primaryId && terminalOnScreen) void fetchPaneState(task.id).catch(() => {});
	}, [task.id, task.updatedAt, primaryId, terminalOnScreen]);

	// The process exits asynchronously. A narrow header may have no pane controls polling for it.
	useEffect(() => {
		if (!stopSent) return;
		const timer = setTimeout(() => {
			void fetchPaneState(task.id).catch(() => {});
			setStopSent(false);
		}, 2100);
		return () => clearTimeout(timer);
	}, [stopSent, task.id]);

	// An ended session that is back on its own: a window the previous read did not have.
	const readRef = useRef<Set<string> | null>(null);
	useEffect(() => {
		if (!tmux.loaded) {
			readRef.current = null;
			return;
		}
		const before = readRef.current;
		readRef.current = new Set(tmux.windows.map((w) => w.windowId));
		if (ended && tmux.windows.some((w) => !before?.has(w.windowId))) clearTaskTerminalEnded(task.id);
	}, [task.id, tmux.loaded, tmux.windows, ended]);

	// A native terminal has no window list to say so: ask when the task record changes, as an agent that joined changes it.
	const wentAway = native && ended;
	useEffect(() => {
		if (!wentAway) return;
		const stop = subscribePaneState(task.id, (state) => {
			if (!state.sessionAbsent) clearTaskTerminalEnded(task.id);
		});
		void fetchPaneState(task.id).catch(() => {});
		return stop;
	}, [task.id, task.updatedAt, wentAway]);

	// Only the newest click may move the view once tmux answers.
	const clickRef = useRef(0);
	async function whenTmuxAnswers(move: Promise<boolean>, show: () => void) {
		const click = ++clickRef.current;
		const moved = await move;
		if (moved && click === clickRef.current) show();
	}

	function selectWindow(w: TmuxWindowEntry) {
		void whenTmuxAnswers(tmux.navigate({ windowId: w.windowId }), () => {
			focusHarnessChat(task.id, null);
			// The first click of a double-click switches; its late focus must not steal the rename field.
			if (!document.activeElement?.closest("[data-window-rename]")) requestTaskTerminalFocus(task.id, { currentPane: true });
		});
	}

	function selectTerminal() {
		clickRef.current++;
		focusHarnessChat(task.id, null);
		requestTaskTerminalFocus(task.id, { currentPane: true });
	}

	function openWindow() {
		void whenTmuxAnswers(openTmuxWindow(task.id), () => {
			clearTaskTerminalEnded(task.id);
			focusHarnessChat(task.id, null);
			requestTaskTerminalFocus(task.id);
		});
	}

	function selectChat(event: MouseEvent<HTMLButtonElement>, id: string) {
		clickRef.current++;
		focusHarnessChat(task.id, id);
		if (!event.detail || isTouchPrimary()) return;
		event.currentTarget.blur();
		if (id === chatId) document.getElementById(`${agentTabId(task.id, id)}-panel`)?.querySelector<HTMLElement>('[data-testid="harness-composer-input"]')?.focus();
	}

	function closeNativeTerminal() {
		void closeTmuxWindow(task.id, undefined, t).catch((error) => toast.error(t("panes.actionFailed", { error: String(error) }), { taskId: task.id }));
	}

	async function closeChat(id: string, name: string, fromKeyboard = false) {
		if (closing) return;
		setClosing(id);
		try {
			const unsent = holdsUnsentInput(harnessConversationKey(task.id, id));
			let result = unsent ? null : await api.request.closeHarnessChat({ ...ids, chatId: id });
			if (!result?.closed) {
				if (!await confirm({
					title: t("harness.closeChatTitle", { name }),
					message: t("harness.closeChatBody"),
					confirmLabel: t("harness.closeChat"),
					danger: true,
				})) return;
				result = await api.request.closeHarnessChat({ ...ids, chatId: id, force: true });
			}
			if (!result.closed) return;
			dispatch({ type: "updateTask", task: result.task });
			// The tab that had the keyboard is gone: the one now on screen takes it, or the terminal when no row is left.
			if (fromKeyboard) requestAnimationFrame(() => {
				const tab = strip.listRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
				if (tab) tab.focus();
				else requestTaskTerminalFocus(task.id, { currentPane: true });
			});
		} catch (error) {
			toast.error(t("harness.closeChatFailed", { name, error: String(error) }), { taskId: task.id });
		} finally {
			setClosing(null);
		}
	}

	async function promote() {
		setPending(true);
		try {
			const updated = await api.request.setPrimaryChat({ ...ids, chatId });
			dispatch({ type: "updateTask", task: updated });
		} catch (error) {
			toast.error(t("harness.primaryFailed", { error: String(error) }), { taskId: task.id });
		} finally {
			setPending(false);
		}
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

	const terminalId = agentTabId(task.id);
	const closeSingle = native && (dev3 || hasUserTerminal(task)) ? closeNativeTerminal : undefined;

	const chatGroup = (
		<Fragment key="chats">
			{chatTabs.map(({ id, name }) => {
				// The task's main agent has no close: another one takes over first.
				const close = dev3 || id === primaryId ? undefined : (fromKeyboard?: boolean) => void closeChat(id, name, fromKeyboard);
				return (
					<div key={id} role="presentation" className="group relative flex flex-shrink-0">
						<button
							type="button"
							role="tab"
							id={agentTabId(task.id, id)}
							aria-controls={`${agentTabId(task.id, id)}-panel`}
							aria-selected={chatId === id}
							aria-busy={closing === id || undefined}
							tabIndex={chatId === id ? 0 : -1}
							className={`${tabClass(chatId === id)} pl-2 ${close ? "pr-6 [@media(pointer:coarse)]:pr-8" : "pr-2"} ${closing === id ? "opacity-50" : ""} ${TOUCH_TARGET}`}
							onClick={(event) => selectChat(event, id)}
							onMouseDown={(event) => { if (event.button === 1) event.preventDefault(); }}
							onAuxClick={(event) => { if (event.button === 1) close?.(); }}
							onKeyDown={(event) => {
								if (!close || (event.key !== "Delete" && event.key !== "Backspace")) return;
								event.preventDefault();
								close(true);
							}}
						>
							<Dev3EyeGlyph className={`h-3 w-3 flex-shrink-0 ${chatId === id ? "text-accent" : "text-fg-muted"}`} />
							{name}
							{(dev3 || id === primaryId) && <span className={TAB_BADGE}>{t("harness.primaryChat")}</span>}
						</button>
						{close && <TabCloseButton label={t("windowNav.close", { name })} selected={chatId === id} tabIndex={-1} onClick={() => close()} />}
					</div>
				);
			})}
		</Fragment>
	);

	const terminalGroup = (
		<Fragment key="terminal">
			{windows.map((w) => (
				<WindowTab
					key={w.windowId}
					strip={strip}
					window={w}
					// A leading agent repaints all the time, so its own window shows no output dot.
					unseen={tmux.unseen.has(w.windowId) && (chatLeads || !isMainWindow(w))}
					title={windowTitle(w)}
					home={!chatLeads && isMainWindow(w)}
					agentWorking={isTaskWorking(task)}
					agentWaiting={task.status === "user-questions" && !isTaskAgentless(task)}
					badge={isMainWindow(w) ? terminalBadge : undefined}
					id={w.windowId === activeWindowId ? terminalId : undefined}
					controls={`${terminalId}-panel`}
					className={TOUCH_TARGET}
					onSelect={selectWindow}
				/>
			))}
			{singleTab && (
				<div role="presentation" className="group relative flex flex-shrink-0">
					<button
						type="button"
						role="tab"
						id={terminalId}
						aria-controls={`${terminalId}-panel`}
						aria-selected={terminalOnScreen}
						tabIndex={terminalOnScreen ? 0 : -1}
						className={`${tabClass(terminalOnScreen)} pl-2 ${closeSingle ? "pr-6" : "pr-2"} ${TOUCH_TARGET}`}
						onClick={selectTerminal}
						onKeyDown={(event) => {
							if (!closeSingle || (event.key !== "Delete" && event.key !== "Backspace")) return;
							event.preventDefault();
							closeSingle();
							document.getElementById(agentTabId(task.id, chatId ?? primary?.id ?? DEV3_CONVERSATION_TAB))?.focus();
						}}
					>
						{singleName}
						{terminalBadge && <span className={TAB_BADGE}>{terminalBadge}</span>}
					</button>
					{closeSingle && <TabCloseButton label={t("windowNav.close", { name: singleName })} selected={terminalOnScreen} tabIndex={-1} onClick={closeSingle} />}
				</div>
			)}
		</Fragment>
	);

	const divider = <span key="divider" aria-hidden="true" data-tab-divider="" className="mx-1 h-4 w-px shrink-0 bg-edge" />;

	if (!shown) return null;

	return (
		<div className="flex min-w-0 shrink-0 flex-wrap items-center gap-1 border-b border-edge bg-glass-panel px-2 py-1">
			{/* The strip's own padding keeps focus outlines clear of its scroll clip. */}
			<div className="-m-1 flex min-w-0 grow shrink basis-60 items-center gap-1 overflow-x-auto overflow-y-hidden p-1 window-nav-scroll">
				<div
					ref={strip.listRef}
					role="tablist"
					aria-label={t("harness.agentTabs")}
					aria-orientation="horizontal"
					onKeyDown={strip.onKeyDown}
					className="flex shrink-0 items-center gap-1"
				>
					{chatLeads ? [chatGroup, divider, terminalGroup] : [terminalGroup, divider, chatGroup]}
					<WindowTabMenu strip={strip} onSelect={selectWindow} />
				</div>
				{canOpenWindow && <NewWindowButton onClick={openWindow} className={ROUND_TOUCH_TARGET} />}
			</div>
			{(canStop || canPromote) && (
				<div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1">
					{canStop && (
						<button type="button" disabled={pending || stopSent} className={`${ACTION} text-danger hover:bg-danger/10`} onClick={() => void stop()}>
							{t("harness.stopFormer")}
						</button>
					)}
					{canPromote && (
						<Tooltip content={t("harness.makePrimary")} detail={t("harness.makePrimaryHint")}>
							<button type="button" disabled={pending || (terminalOnScreen && stopSent)} className={`${ACTION} text-accent-emphasis hover:bg-accent/10`} onClick={() => void promote()}>
								{t("harness.makePrimary")}
							</button>
						</Tooltip>
					)}
				</div>
			)}
			{terminalOnScreen && <div ref={onToolbarSlot} className="flex shrink-0 empty:hidden" />}
			<div role="status" aria-live="polite" className="sr-only">
				{windows.length > 0 && tmux.arrived ? t("windowNav.arrived", { name: windowName(tmux.arrived, t, windowTitle(tmux.arrived)) }) : ""}
			</div>
		</div>
	);
}
