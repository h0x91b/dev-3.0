import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { closeTmuxWindow, openTmuxWindow } from "../../terminal-window-nav";
import { createPortal } from "react-dom";
import { useT, type TFunction } from "../../i18n";
import { shortcutById, shortcutKeysFor } from "../../keymap";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import { useNarrowViewport } from "../../hooks/useNarrowViewport";
import { CAROUSEL_MAX_WIDTH } from "../MobileBoardCarousel";
import { startClosePanePicker } from "../../close-pane-picker";
import Tooltip from "../Tooltip";
import {
	ClosePaneIcon,
	CloseWindowIcon,
	CycleLayoutIcon,
	LayoutEvenHIcon,
	LayoutEvenVIcon,
	LayoutMainHIcon,
	LayoutMainVIcon,
	LayoutTiledIcon,
	NewWindowIcon,
	SplitHIcon,
	SplitVIcon,
	ZoomPaneIcon,
} from "../TmuxIcons";
import { taskPaneSupports, type TaskAgentPane } from "../../../shared/task-panes";
import { api } from "../../rpc";
import { currentNativePaneFocus } from "../../native-pane-focus";
import { fetchPaneState, runPaneAction } from "../../pane-state-bus";
import { useTaskPaneState } from "../../hooks/useTaskPaneState";
import { toast } from "../../toast";

interface TaskPaneControlsProps {
	taskId: string;
	/** Drop the layout button's text label when the inspector bar is short on width. */
	compact?: boolean;
}

type PaneAction =
	| "splitH"
	| "splitV"
	| "newWindow"
	| "zoom"
	| "swapNext"
	| "swapPrev"
	| "nextLayout"
	| "close"
	| "layoutTiled"
	| "layoutEvenH"
	| "layoutEvenV"
	| "layoutMainH"
	| "layoutMainV";

type LayoutAction = "layoutTiled" | "layoutEvenH" | "layoutEvenV" | "layoutMainH" | "layoutMainV";

/** Reconciliation only: every action delivers its own state through the bus. */
const PANE_STATE_POLL_MS = 3000;

/**
 * Swap lives in the layout menu rather than the bar: the bar is already at its
 * four-visible budget, and swap is an occasional rearrange, not a per-minute action.
 */
const SWAP_ROWS: { action: PaneAction; descKey: Parameters<TFunction>[0]; shortcutId: string }[] = [
	{ action: "swapPrev", descKey: "panes.swapPrev", shortcutId: "pane-swap-prev" },
	{ action: "swapNext", descKey: "panes.swapNext", shortcutId: "pane-swap-next" },
];

/** The app-level combo, whatever the user rebound it to. Empty when it has none. */
function swapShortcutKeys(id: string): string {
	const spec = shortcutById(id);
	return spec ? shortcutKeysFor(spec) : "";
}

export default function TaskPaneControls({ taskId, compact = false }: TaskPaneControlsProps) {
	const t = useT();
	const narrow = useNarrowViewport(CAROUSEL_MAX_WIDTH);
	// Every state arrival — this component's poll, the canvas's poll, or any action's
	// own response — reaches us through the bus, so both surfaces move together.
	const paneState = useTaskPaneState(taskId);
	// An action is in flight. Set before awaiting, so the click is acknowledged on the
	// next rendered frame and a second click cannot start a duplicate mutation.
	const [actionBusy, setActionBusy] = useState(false);
	const actionBusyRef = useRef(false);

	const [layoutOpen, setLayoutOpen] = useState(false);
	const [layoutPos, setLayoutPos] = useState({ top: 0, left: 0 });
	const [layoutVisible, setLayoutVisible] = useState(false);
	const [activeLayout, setActiveLayout] = useState<LayoutAction | null>(null);
	const layoutTriggerRef = useRef<HTMLButtonElement>(null);
	const layoutMenuRef = useRef<HTMLDivElement>(null);
	const layoutTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	useEffect(() => {
		const fetch = () => { void fetchPaneState(taskId).catch(() => {}); };
		fetch();
		const timer = setInterval(fetch, PANE_STATE_POLL_MS);
		return () => clearInterval(timer);
	}, [taskId]);

	function clearLayoutTimeout() {
		if (layoutTimeoutRef.current) {
			clearTimeout(layoutTimeoutRef.current);
			layoutTimeoutRef.current = null;
		}
	}

	function showLayout() {
		clearLayoutTimeout();
		if (!layoutOpen && layoutTriggerRef.current) {
			const rect = layoutTriggerRef.current.getBoundingClientRect();
			setLayoutPos({ top: rect.bottom + 6, left: rect.right });
			setLayoutVisible(false);
			setLayoutOpen(true);
		}
	}

	function hideLayout() {
		clearLayoutTimeout();
		layoutTimeoutRef.current = setTimeout(() => {
			setLayoutOpen(false);
			setLayoutVisible(false);
		}, 200);
	}

	useEffect(() => clearLayoutTimeout, []);

	useEscapeKey(
		() => {
			setLayoutOpen(false);
			setLayoutVisible(false);
		},
		{ enabled: layoutOpen },
	);

	useLayoutEffect(() => {
		if (!layoutOpen || !layoutMenuRef.current || !layoutTriggerRef.current) return;
		const menu = layoutMenuRef.current.getBoundingClientRect();
		const trigger = layoutTriggerRef.current.getBoundingClientRect();
		const vw = window.innerWidth;
		const vh = window.innerHeight;
		const pad = 8;
		let top = trigger.bottom + 6;
		let left = trigger.right - menu.width;
		if (top + menu.height > vh - pad) top = trigger.top - menu.height - 6;
		if (left + menu.width > vw - pad) left = vw - menu.width - pad;
		if (left < pad) left = pad;
		if (top < pad) top = pad;
		setLayoutPos({ top, left });
		setLayoutVisible(true);
	}, [layoutOpen]);

	/** Re-read pane state after any mutating action so capabilities stay fresh. */
	function refreshState() {
		void fetchPaneState(taskId).catch(() => {});
	}

	/**
	 * Hold the controls for the duration of one action. The flag is a ref as well as
	 * state because two clicks in the same frame would both read a stale `actionBusy`.
	 */
	function withBusy<T>(run: () => Promise<T>): Promise<T | undefined> {
		if (actionBusyRef.current) return Promise.resolve(undefined);
		actionBusyRef.current = true;
		setActionBusy(true);
		return run().finally(() => {
			actionBusyRef.current = false;
			setActionBusy(false);
		});
	}

	const handleAction = (action: PaneAction) => async (event: ReactMouseEvent<HTMLButtonElement>) => {
		event.stopPropagation();
		if (action === "newWindow") {
			void openTmuxWindow(taskId);
			return;
		}
		if (action === "close") {
			const closeTarget = paneState?.backend === "native" ? currentNativePaneFocus(taskId) ?? undefined : undefined;
			void withBusy(() => runPaneAction(taskId, { kind: "close", paneId: closeTarget }).catch(() => {}).finally(refreshState));
			return;
		}
		// Native focus is client-local, so the viewer tells us which pane to act on;
		// a tmux pane id would be meaningless here, hence native-only.
		const target = paneState?.backend === "native" ? currentNativePaneFocus(taskId) ?? undefined : undefined;
		const actionMap: Record<string, import("../../../shared/task-panes").TaskPaneAction> = {
			splitH: { kind: "splitH", paneId: target },
			splitV: { kind: "splitV", paneId: target },
			zoom: { kind: "zoom", mode: "toggle", paneId: target },
			swapNext: { kind: "swapStep", step: "next", paneId: target },
			swapPrev: { kind: "swapStep", step: "prev", paneId: target },
			nextLayout: { kind: "layoutCycle" },
			layoutTiled: { kind: "layoutPreset", preset: "tiled" },
			layoutEvenH: { kind: "layoutPreset", preset: "evenH" },
			layoutEvenV: { kind: "layoutPreset", preset: "evenV" },
			layoutMainH: { kind: "layoutPreset", preset: "mainH" },
			layoutMainV: { kind: "layoutPreset", preset: "mainV" },
		};
		const paneAction = actionMap[action];
		if (paneAction) {
			void withBusy(() =>
				runPaneAction(taskId, paneAction).catch((err) =>
					toast.error(t("panes.actionFailed", { error: String(err) }), { taskId }),
				),
			);
		}
	};

	const makeMainAgent = (pane: TaskAgentPane) => {
		setLayoutOpen(false);
		setLayoutVisible(false);
		if (pane.main) return;
		void withBusy(() =>
			api.request.setMainAgentPane({ taskId, paneId: pane.paneId })
				.then((outcome) => {
					if (outcome.outcome === "refused") toast.error(outcome.message, { taskId });
					else toast.success(t("panes.mainAgentChanged", { agent: pane.agent }), { taskId });
				})
				.catch((err) => toast.error(t("panes.actionFailed", { error: String(err) }), { taskId }))
				.finally(refreshState),
		);
	};

	const handleClosePane = (event: ReactMouseEvent<HTMLButtonElement>) => {
		event.stopPropagation();
		if (narrow) {
			void handleAction("close")(event);
			return;
		}
		startClosePanePicker(taskId);
	};

	const handleCloseWindow = (event: ReactMouseEvent<HTMLButtonElement>) => {
		event.stopPropagation();
		void withBusy(() =>
			closeTmuxWindow(taskId, undefined, t)
				.catch((err) => toast.error(t("panes.actionFailed", { error: String(err) }), { taskId }))
				.finally(refreshState),
		);
	};

	const cycleLayout = (event: ReactMouseEvent<HTMLButtonElement>) => {
		setActiveLayout(null);
		void handleAction("nextLayout")(event);
	};

	const applyLayout = (action: LayoutAction) => (event: ReactMouseEvent<HTMLButtonElement>) => {
		setActiveLayout(action);
		setLayoutOpen(false);
		setLayoutVisible(false);
		void handleAction(action)(event);
	};

	// Capability checks (fall back to permissive defaults while state loads).
	const supportsSplit = paneState === null || taskPaneSupports(paneState, "split");
	const showNewWindow = paneState !== null && taskPaneSupports(paneState, "newWindow");
	// Only when the host would close it: a spare window, or a secondary terminal's last one.
	const showCloseWindow = paneState !== null && taskPaneSupports(paneState, "closeWindow");
	const isNative = paneState?.backend === "native";

	// Layout, zoom and close only mean anything once the task has a second pane —
	// a single-pane terminal shows just split / new window / shortcuts.
	const multiPane = (paneState?.panes.length ?? 0) > 1;

	// An in-flight action withholds every mutating control, not just the one
	// clicked: they all rewrite the same tree.
	const canSplit = supportsSplit && !actionBusy;
	const canZoom = !actionBusy;
	const canSwap = paneState !== null && taskPaneSupports(paneState, "swap") && !actionBusy;
	// Present only while two or more live agents could hold the role.
	const agentPanes = paneState?.agentPanes ?? [];
	const canClose = !actionBusy;
	const closeWarnClass = "text-warning-strong hover:bg-warning/15 border-warning/30";
	const layoutDisabled = actionBusy;

	// Neutral like the rest of the session bar (see the #1418 pass): only Close pane
	// keeps a colour, because red here means "destroys something".
	const tmuxBtnClass = "tmux-anim px-1.5 py-1 rounded text-dense font-medium transition-colors text-fg-3 hover:text-fg hover:bg-elevated border border-edge flex items-center gap-1";
	const tmuxBtnDisabledClass = "px-1.5 py-1 rounded text-dense font-medium text-fg-muted bg-elevated/50 border border-edge/50 flex items-center gap-1 cursor-not-allowed opacity-50";
	const tmuxSvgClass = "w-4 h-4";

	const cycleIcon: ReactNode = <CycleLayoutIcon className={tmuxSvgClass} />;

	const layoutIcons: Record<LayoutAction, ReactNode> = {
		layoutTiled: <LayoutTiledIcon className={tmuxSvgClass} />,
		layoutEvenH: <LayoutEvenHIcon className={tmuxSvgClass} />,
		layoutEvenV: <LayoutEvenVIcon className={tmuxSvgClass} />,
		layoutMainH: <LayoutMainHIcon className={tmuxSvgClass} />,
		layoutMainV: <LayoutMainVIcon className={tmuxSvgClass} />,
	};

	const layouts: { action: LayoutAction; descKey: Parameters<typeof t>[0]; shortcut: string }[] = [
		{ action: "layoutTiled", descKey: "tmux.layoutTiledDesc", shortcut: "⌃B M-5" },
		{ action: "layoutEvenH", descKey: "tmux.layoutEvenHDesc", shortcut: "⌃B M-1" },
		{ action: "layoutEvenV", descKey: "tmux.layoutEvenVDesc", shortcut: "⌃B M-2" },
		{ action: "layoutMainH", descKey: "tmux.layoutMainHDesc", shortcut: "⌃B M-3" },
		{ action: "layoutMainV", descKey: "tmux.layoutMainVDesc", shortcut: "⌃B M-4" },
	];

	return (
		<>
			<div className="flex items-center gap-1.5 flex-shrink-0" aria-busy={actionBusy}>
				<Tooltip content={t("tmux.splitHDesc")} detail={t("ttip.tmux.splitH")}>
					<button
						className={canSplit ? tmuxBtnClass : tmuxBtnDisabledClass}
						disabled={!canSplit}
						onClick={canSplit ? handleAction("splitH") : undefined}
						aria-label={t("tmux.splitHDesc")}
					>
						<SplitHIcon className={tmuxSvgClass} />
					</button>
				</Tooltip>
				<Tooltip content={t("tmux.splitVDesc")} detail={t("ttip.tmux.splitV")}>
					<button
						className={canSplit ? tmuxBtnClass : tmuxBtnDisabledClass}
						disabled={!canSplit}
						onClick={canSplit ? handleAction("splitV") : undefined}
						aria-label={t("tmux.splitVDesc")}
					>
						<SplitVIcon className={tmuxSvgClass} />
					</button>
				</Tooltip>

				{showNewWindow && (
					<Tooltip content={t("tmux.newWindowDesc")}>
						<button
							className={tmuxBtnClass}
							onClick={(e) => { e.stopPropagation(); void openTmuxWindow(taskId); }}
							aria-label={t("tmux.newWindowDesc")}
						>
							<NewWindowIcon className={tmuxSvgClass} />
						</button>
					</Tooltip>
				)}

				{showCloseWindow && (
					<Tooltip content={t("tmux.closeWindowDesc")} detail={t("ttip.tmux.closeWindow")}>
						{/* Amber like Close pane: the window goes, the worktree stays. */}
						<button
							className={`${canClose ? tmuxBtnClass : tmuxBtnDisabledClass} ${canClose ? closeWarnClass : ""}`}
							disabled={!canClose}
							onClick={canClose ? handleCloseWindow : undefined}
							aria-label={t("tmux.closeWindowDesc")}
						>
							<CloseWindowIcon className={tmuxSvgClass} />
						</button>
					</Tooltip>
				)}

				{multiPane && (
					<Tooltip content={t("tmux.nextLayoutDesc")} detail={t("ttip.tmux.nextLayout")}>
						<div
							className={`flex items-stretch rounded ${layoutDisabled ? "opacity-50 cursor-not-allowed" : "text-fg-3 border border-edge"} overflow-hidden`}
							onMouseEnter={showLayout}
							onMouseLeave={hideLayout}
						>
							<button
								className={`tmux-anim px-1.5 py-1 text-dense font-medium transition-colors ${layoutDisabled ? "text-fg-muted bg-elevated/50 border border-edge/50 cursor-not-allowed" : "text-fg-3 hover:text-fg hover:bg-elevated"} flex items-center gap-1`}
								disabled={layoutDisabled}
								onClick={!layoutDisabled ? cycleLayout : undefined}
								aria-label={t("tmux.nextLayoutDesc")}
							>
								{cycleIcon}
								{!compact && <span>{t("panes.layoutLabel")}</span>}
							</button>
							<button
								ref={layoutTriggerRef}
								className="px-1 py-1 transition-colors hover:text-fg hover:bg-elevated border-l border-edge flex items-center justify-center"
								disabled={actionBusy}
								onClick={(event) => {
									event.stopPropagation();
									showLayout();
								}}
								aria-label={t("panes.chooseLayout")}
								aria-haspopup="menu"
								aria-expanded={layoutOpen}
							>
								<svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
									<path d="M6 9 L12 15 L18 9" stroke="currentColor" />
								</svg>
							</button>
						</div>
					</Tooltip>
				)}

				{multiPane && (
					<Tooltip content={t("tmux.zoomDesc")} detail={t("ttip.tmux.zoom")}>
						<button
							className={canZoom ? tmuxBtnClass : tmuxBtnDisabledClass}
							disabled={!canZoom}
							onClick={canZoom ? handleAction("zoom") : undefined}
							aria-label={t("tmux.zoomDesc")}
						>
							<ZoomPaneIcon className={tmuxSvgClass} />
						</button>
					</Tooltip>
				)}

				{multiPane && (
					<>
						<div className="w-px self-stretch bg-edge mx-0.5" aria-hidden="true" />

						<Tooltip content={t("tmux.closePaneDesc")} detail={t("ttip.tmux.closePane")}>
							{/* Amber, matching Hibernate: the pane goes away, the work in the
							    worktree does not. Red is reserved for the irreversible. */}
							<button
								className={`${canClose ? tmuxBtnClass : tmuxBtnDisabledClass} ${canClose ? closeWarnClass : ""}`}
								disabled={!canClose}
								onClick={canClose ? handleClosePane : undefined}
								aria-label={t("tmux.closePaneDesc")}
							>
								<ClosePaneIcon className={tmuxSvgClass} />
							</button>
						</Tooltip>
					</>
				)}
			</div>

			{multiPane && layoutOpen && createPortal(
				<div
					ref={layoutMenuRef}
					role="menu"
					className="fixed z-50 glass-float rounded-xl shadow-2xl shadow-black/40 border border-edge-active p-2 min-w-[15rem]"
					style={{ top: layoutPos.top, left: layoutPos.left, visibility: layoutVisible ? "visible" : "hidden" }}
					onMouseEnter={showLayout}
					onMouseLeave={hideLayout}
				>
					<div className="text-xs font-semibold text-fg px-1.5 pt-1 pb-2">{t("tmux.layoutMenuTitle")}</div>
					<button
						role="menuitem"
						onClick={(event) => {
							setLayoutOpen(false);
							setLayoutVisible(false);
							cycleLayout(event);
						}}
						className="tmux-anim w-full flex items-center gap-2.5 px-2 py-1.5 rounded-lg text-left transition-colors hover:bg-overlay-hover border border-transparent"
					>
						<span className="flex-shrink-0 text-fg-2">{cycleIcon}</span>
						<span className="text-xs flex-1 text-fg-2">{t("tmux.nextLayoutDesc")}</span>
						{!isNative && <kbd className="font-mono text-dense text-fg-muted flex-shrink-0">⌃B ␣</kbd>}
					</button>
					<div className="my-1 border-t border-edge" />
					{layouts.map(({ action, descKey, shortcut }) => {
						const active = activeLayout === action;
						return (
							<button
								key={action}
								role="menuitemradio"
								aria-checked={active}
								onClick={applyLayout(action)}
								className={`tmux-anim w-full flex items-center gap-2.5 px-2 py-1.5 rounded-lg text-left transition-colors ${
									active ? "bg-accent/10 border border-accent/20" : "hover:bg-overlay-hover border border-transparent"
								}`}
							>
								<span className={`flex-shrink-0 ${active ? "text-accent" : "text-fg-2"}`}>
									{layoutIcons[action]}
								</span>
								<span className={`text-xs flex-1 ${active ? "text-accent font-medium" : "text-fg-2"}`}>{t(descKey)}</span>
								{active && (
									<svg className="w-3.5 h-3.5 text-accent flex-shrink-0" viewBox="0 0 16 16" fill="none">
										<path d="M3 8 L6.5 11.5 L13 4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
									</svg>
								)}
								{!isNative && <kbd className="font-mono text-dense text-fg-muted flex-shrink-0">{shortcut}</kbd>}
							</button>
						);
					})}
					{canSwap && (
						<>
							<div className="my-1 border-t border-edge" />
							<div className="text-xs font-semibold text-fg px-1.5 pt-1 pb-2">{t("panes.swapMenuTitle")}</div>
							{SWAP_ROWS.map(({ action, descKey, shortcutId }) => (
								<button
									key={action}
									role="menuitem"
									onClick={(event) => {
										setLayoutOpen(false);
										setLayoutVisible(false);
										void handleAction(action)(event);
									}}
									className="w-full flex items-center gap-2.5 px-2 py-1.5 rounded-lg text-left transition-colors hover:bg-overlay-hover border border-transparent"
								>
									<span className="text-xs flex-1 text-fg-2">{t(descKey)}</span>
									<kbd className="font-mono text-dense text-fg-muted flex-shrink-0">
										{swapShortcutKeys(shortcutId)}
									</kbd>
								</button>
							))}
						</>
					)}
					{agentPanes.length > 1 && (
						<>
							<div className="my-1 border-t border-edge" />
							<div className="px-1.5 pt-1 pb-2">
								<div className="text-xs font-semibold text-fg">{t("panes.mainAgentMenuTitle")}</div>
								<div className="text-dense text-fg-3 mt-0.5">{t("panes.mainAgentHint")}</div>
							</div>
							{agentPanes.map((pane) => (
								<button
									key={pane.paneId}
									role="menuitemradio"
									aria-checked={pane.main}
									disabled={actionBusy}
									onClick={() => makeMainAgent(pane)}
									data-testid={`main-agent-${pane.paneId}`}
									className={`w-full flex items-center gap-2.5 px-2 py-1.5 rounded-lg text-left transition-colors ${
										pane.main ? "bg-accent/10 border border-accent/20" : "hover:bg-overlay-hover border border-transparent"
									}`}
								>
									<span className={`text-xs flex-1 min-w-0 truncate ${pane.main ? "text-accent font-medium" : "text-fg-2"}`}>{pane.agent}</span>
									<span className="font-mono text-dense text-fg-muted flex-shrink-0">{pane.paneId}</span>
									<span className="w-3.5 h-3.5 flex-shrink-0" aria-hidden="true">
										{pane.main && (
											<svg className="w-3.5 h-3.5 text-accent" viewBox="0 0 16 16" fill="none">
												<path d="M3 8 L6.5 11.5 L13 4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
											</svg>
										)}
									</span>
								</button>
							))}
						</>
					)}
				</div>,
				document.body,
			)}

		</>
	);
}
