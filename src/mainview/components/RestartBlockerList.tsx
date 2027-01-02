import { useEffect, useRef, useState } from "react";
import { isDev3Variant } from "../../shared/dev3-agent";
import { harnessChatId, harnessChatNumbers, harnessConversationKey, harnessOwnerTaskId } from "../../shared/harness-chats";
import type { RestartChat } from "../../shared/restart-wait";
import { ACTIVE_STATUSES, getTaskTitle, taskSeqLabel, type Project, type Task } from "../../shared/types";
import { focusHarnessChat } from "../harness/chat-selection";
import { isChatSpot, type UnsavedKind, useUnsavedSpots } from "../harness/unsent-drafts";
import { useHeaderFlyout } from "../hooks/useHeaderFlyout";
import { useNarrowViewport } from "../hooks/useNarrowViewport";
import { type TranslationKey, useT } from "../i18n";
import { api } from "../rpc";
import { useProjectPrivacy } from "../sensitive-projects";
import { getTaskOpenMode, taskOpenRoute, type Route } from "../state";
import BottomSheet from "./BottomSheet";
import { DEV3_CONVERSATION_TAB } from "./TaskTabs";
import { ForwardIcon } from "./HeaderIcons";
import HeaderFlyoutPanel from "./HeaderFlyoutPanel";
import { CAROUSEL_MAX_WIDTH } from "./MobileBoardCarousel";

const PANEL_WIDTH = 340;

const DRAFT_LABEL = {
	text: "update.blockerText",
	attachments: "update.blockerAttachments",
	stash: "update.blockerStash",
} as const satisfies Record<UnsavedKind, TranslationKey>;

interface Blocker {
	key: string;
	taskId: string;
	chatId: string | null;
	/** Null for text whose chat never showed here: its task tells the project once found. */
	projectId: string | null;
	reasons: TranslationKey[];
}

/** The tasks behind the rows, from any board: a Task, null once known to be gone, undefined while looked up. */
export function useBlockerTasks(blockers: { taskId: string; projectId: string | null }[], boardTasks: Task[]): (taskId: string) => Task | null | undefined {
	const [found, setFound] = useState<ReadonlyMap<string, Task | null>>(new Map());
	const find = (taskId: string) => boardTasks.find((task) => task.id === taskId) ?? found.get(taskId);
	const unknown = blockers.filter(({ taskId }) => find(taskId) === undefined);
	const unknownKey = unknown.map(({ taskId }) => taskId).join();

	useEffect(() => {
		if (!unknownKey) return;
		let cancelled = false;
		void (async () => {
			let tasks = (await api.request.getAllProjectTasks()).flatMap((board) => board.tasks);
			const missed = unknown.filter(({ taskId }) => !tasks.some((task) => task.id === taskId));
			// That list holds active tasks only; a draft can sit in a closed one.
			const boards = [...new Set(missed.flatMap(({ projectId }) => projectId ?? []))];
			const rest = await Promise.all(boards.map((projectId) => api.request.getTasks({ projectId }).catch(() => [])));
			tasks = [...tasks, ...rest.flat()];
			if (cancelled) return;
			setFound((known) => new Map([...known, ...unknown.map(({ taskId }) => [taskId, tasks.find((task) => task.id === taskId) ?? null] as const)]));
		})().catch((err) => console.error("Could not read the tasks holding the restart", err));
		return () => { cancelled = true; };
	}, [unknownKey]);

	useEffect(() => {
		const put = (taskId: string, task: Task | null) => setFound((known) => (known.has(taskId) ? new Map(known).set(taskId, task) : known));
		const onUpdated = (e: Event) => {
			const { task } = (e as CustomEvent<{ task: Task }>).detail;
			put(task.id, task);
		};
		const onRemoved = (e: Event) => put((e as CustomEvent<{ taskId: string }>).detail.taskId, null);
		window.addEventListener("rpc:taskUpdated", onUpdated);
		window.addEventListener("rpc:taskRemoved", onRemoved);
		return () => {
			window.removeEventListener("rpc:taskUpdated", onUpdated);
			window.removeEventListener("rpc:taskRemoved", onRemoved);
		};
	}, []);

	return find;
}

export interface RestartBlockerListProps {
	/** The conversations the host's restart gate waits for. */
	chats: RestartChat[];
	/** A restart is pending, so what this window could not save holds it too and is listed. */
	waiting: boolean;
	/** Windows or tabs whose unsaved text the host says is now the only thing left. */
	draftsHeld: number;
	tasks: Task[];
	projects: Project[];
	currentProjectId: string | null;
	navigate: (route: Route) => void;
	onOpen: () => void;
}

/**
 * One row of the update popover that opens, beside it, the chats holding an app restart, each a link to that chat.
 * Opening one only navigates: the restart keeps waiting.
 * Drafts are this page's own; the host never learns which chat holds one.
 */
export default function RestartBlockerList({ chats, waiting, draftsHeld, tasks, projects, currentProjectId, navigate, onOpen }: RestartBlockerListProps) {
	const t = useT();
	const { maskClass } = useProjectPrivacy();
	const spots = useUnsavedSpots().filter(isChatSpot);
	const drafts = waiting ? spots : [];

	const rows = new Map<string, Blocker>();
	for (const chat of chats) {
		const key = harnessConversationKey(chat.taskId, chat.chatId);
		rows.set(key, { ...chat, key, reasons: ["update.blockerWorking"] });
	}
	for (const { chatKey, kind, projectId } of drafts) {
		const row = rows.get(chatKey) ?? { key: chatKey, taskId: harnessOwnerTaskId(chatKey), chatId: harnessChatId(chatKey) ?? null, projectId, reasons: [] };
		row.reasons.push(DRAFT_LABEL[kind]);
		rows.set(chatKey, row);
	}
	const blockers = [...rows.values()];
	const find = useBlockerTasks(blockers, tasks);

	const isNarrow = useNarrowViewport(CAROUSEL_MAX_WIDTH);
	const flyout = useHeaderFlyout({ variant: "menu", isNarrow, repositionKey: blockers.length });
	const empty = blockers.length === 0;
	const { close, pinned, pos, popRef } = flyout;
	useEffect(() => { if (empty) close(); }, [empty, close]);
	// The panel sits at the end of the page, out of Tab's reach, so a keyboard click moves focus into it.
	const byKeyboard = useRef(false);
	useEffect(() => {
		// Hidden until placed, and a hidden panel takes no focus.
		if (!pinned || !pos || !byKeyboard.current) return;
		byKeyboard.current = false;
		popRef.current?.querySelector("button")?.focus();
	}, [pinned, pos, popRef]);

	function open(blocker: Blocker, task: Task) {
		// A task's own dev3 conversation has a tab only beside a terminal; any other chat is picked by its id.
		const tab = blocker.chatId ?? (isDev3Variant(task) ? DEV3_CONVERSATION_TAB : null);
		if (tab) focusHarnessChat(task.id, tab);
		onOpen();
		navigate(taskOpenRoute(task.id, task.projectId, getTaskOpenMode(), !ACTIVE_STATUSES.includes(task.status)));
	}

	const list = (
		<ul aria-label={t("update.blockersLabel")} data-testid="update-blockers">
			{blockers.map((blocker) => {
				const task = find(blocker.taskId);
				const projectId = task?.projectId ?? blocker.projectId;
				const mask = maskClass(projectId);
				const project = projectId !== currentProjectId ? projects.find((each) => each.id === projectId)?.name : undefined;
				const number = task && blocker.chatId ? harnessChatNumbers(task.harnessChats ?? []).get(blocker.chatId) ?? 0 : 0;
				const details = (
					<span className="flex w-full min-w-0 gap-1 text-micro text-fg-3">
						<span className="shrink-0">{blocker.reasons.map((reason) => t(reason)).join(" · ")}</span>
						{number > 0 && <span className="shrink-0">· {t("harness.chatTab", { number: String(number) })}</span>}
						{project && <span className="min-w-0 truncate">· <span className={mask}>{project}</span></span>}
					</span>
				);
				return (
					<li key={blocker.key} data-testid="update-blocker">
						{task ? (
							<button
								type="button"
								onClick={() => open(blocker, task)}
								title={mask ? undefined : getTaskTitle(task)}
								className="flex w-full min-w-0 flex-col gap-0.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-overlay-hover focus-visible:bg-overlay-hover"
							>
								<span className="flex w-full min-w-0 items-baseline gap-1.5">
									<span className="shrink-0 font-mono text-micro font-semibold text-accent">#{taskSeqLabel(task)}</span>
									<span className={`min-w-0 truncate text-xs font-medium text-fg ${mask}`}>{getTaskTitle(task)}</span>
								</span>
								{details}
							</button>
						) : (
							<div className="flex min-w-0 flex-col gap-0.5 px-2 py-1.5">
								<span className="text-xs text-fg-3">{task === null ? t("update.blockerGone") : "…"}</span>
								{details}
							</div>
						)}
					</li>
				);
			})}
		</ul>
	);

	return (
		<>
			{!empty && (
				<button
					ref={flyout.anchorRef}
					type="button"
					data-testid="update-blockers-toggle"
					{...flyout.triggerProps}
					onClick={(e) => {
						byKeyboard.current = e.detail === 0;
						flyout.triggerProps.onClick();
					}}
					className={`flex w-full items-center gap-2 rounded-lg border border-edge px-2.5 py-1.5 text-left text-xs font-medium text-fg transition-colors hover:bg-overlay-hover ${flyout.open ? "bg-overlay-hover" : ""} ${isNarrow ? "min-h-11" : ""}`}
				>
					<span className="min-w-0 flex-1">{t("update.blockersLabel")}</span>
					<span className="tabular-nums text-accent">{blockers.length}</span>
					<ForwardIcon className="h-3 w-3 shrink-0 text-fg-3" />
				</button>
			)}
			{isNarrow ? (
				<BottomSheet open={flyout.open && !empty} onClose={close} title={t("update.blockersLabel")}>{list}</BottomSheet>
			) : flyout.open && !empty && (
				<HeaderFlyoutPanel flyout={flyout} width={PANEL_WIDTH} ariaLabel={t("update.blockersLabel")} testId="update-blockers-panel">
					<div className="p-2">{list}</div>
				</HeaderFlyoutPanel>
			)}
			{waiting && drafts.length === 0 && (
				draftsHeld > 0
					? <p className="text-fg-3 text-xs" data-testid="update-drafts-none-here">{t("update.draftsNoneHere")}</p>
					: <p className="text-fg-3 text-xs" data-testid="update-drafts-hold-note">{t("update.draftsHoldNote")}</p>
			)}
		</>
	);
}
