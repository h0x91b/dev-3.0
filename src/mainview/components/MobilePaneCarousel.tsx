import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { openTmuxWindow } from "../terminal-window-nav";
import { useT } from "../i18n";
import { confirm } from "../confirm";
import BottomSheet from "./BottomSheet";
import PaneMapSheet from "./PaneMapSheet";
import { ClosePaneIcon, ManagePanesIcon, NewWindowIcon, SplitHIcon, SplitVIcon } from "./TmuxIcons";
import { fetchPaneState, runPaneAction } from "../pane-state-bus";
import { taskPaneSupports } from "../../shared/task-panes";

type ManageAction = "splitH" | "splitV" | "newWindow" | "close";

/**
 * Narrow-viewport terminal pane switcher. The tmux window is kept zoomed to one
 * pane (so only one shows at a time). A top bar — ‹ prev · a named-pane dropdown ·
 * next › — switches panes and re-zooms the target; Arrow keys, a horizontal swipe
 * over the terminal, and a horizontal trackpad scroll do the same.
 *
 * The buttons/dropdown are the reliable path. The swipe is best-effort: the
 * ghostty canvas turns touch into mouse events (selection / SGR mouse for
 * vim/htop/less), so we arbitrate by axis in the CAPTURE phase — a clearly
 * horizontal drag is ours (preventDefault + stopPropagation so the canvas never
 * sees the move, and we collapse any nascent selection at the START coords),
 * while a vertical drag or a tap falls through to the terminal untouched.
 */
const PANE_POLL_MS = 3000;
const SWIPE_DECIDE_PX = 10; // movement before we lock the gesture axis
const SWIPE_COMMIT_PX = 50; // horizontal distance that triggers a pane change
const SWIPE_FOLLOW_MAX = 80; // clamp for the live drag-follow translate
const WHEEL_COMMIT_PX = 90; // accumulated horizontal trackpad delta per switch

interface PaneInfo {
	count: number;
	activeIndex: number;
	zoomed: boolean;
	labels: string[];
	paneIds: string[];
	/** The native backend has no windows. */
	canOpenWindow: boolean;
}

function prefersReducedMotion(): boolean {
	return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function MobilePaneCarousel({ taskId, refreshKey, children }: { taskId: string; refreshKey?: number | string | null; children: ReactNode }) {
	const t = useT();
	const [info, setInfo] = useState<PaneInfo>({ count: 0, activeIndex: 0, zoomed: false, labels: [], paneIds: [], canOpenWindow: false });
	const [dragDx, setDragDx] = useState(0);
	const [menuOpen, setMenuOpen] = useState(false);
	const [mapOpen, setMapOpen] = useState(false);
	const [sheetOpen, setSheetOpen] = useState(false);
	// Auto-zoom only the FIRST time a multi-pane session is seen, so we never
	// fight a user who deliberately un-zoomed to inspect the split.
	const zoomedOnEntryRef = useRef(false);
	const busyRef = useRef(false);
	const wrapRef = useRef<HTMLDivElement>(null);
	const menuRef = useRef<HTMLDivElement>(null);
	// Keep the live count available to the touch/wheel handlers without re-binding.
	const countRef = useRef(0);
	countRef.current = info.count;
	// Same for the pane ids `navigate` resolves an index against. Reading them from
	// state would rebuild `navigate` on every poll — and the poll effect depends on
	// `navigate`, so that turned a 2.5s poll into a ~30 Hz read loop (seq 1382).
	const paneIdsRef = useRef<string[]>([]);
	paneIdsRef.current = info.paneIds;

	/** Read current pane info and update state; optionally navigate and/or enforce zoom. */
	const navigate = useCallback(
		async (opts?: { step?: "next" | "prev"; index?: number; paneId?: string; zoom?: boolean }): Promise<PaneInfo | null> => {
			if (busyRef.current) return null;
			busyRef.current = true;
			try {
				if (opts?.step) {
					await runPaneAction(taskId, { kind: "focusStep", step: opts.step });
				} else if (typeof opts?.index === "number") {
					// Resolve index to paneId from current info (best-effort)
					const targetPaneId = paneIdsRef.current[opts.index];
					if (targetPaneId) {
						await runPaneAction(taskId, { kind: "focus", paneId: targetPaneId });
					}
				} else if (opts?.paneId) {
					await runPaneAction(taskId, { kind: "focus", paneId: opts.paneId });
				}
				if (typeof opts?.zoom === "boolean") {
					await runPaneAction(taskId, { kind: "zoom", mode: opts.zoom ? "on" : "off" });
				}
				const state = await fetchPaneState(taskId);
				const activeIdx = state.panes.findIndex((p) => p.active);
				const res: PaneInfo = {
					count: state.panes.length,
					activeIndex: activeIdx < 0 ? 0 : activeIdx,
					zoomed: !!state.zoomedPaneId,
					labels: state.panes.map((p) => p.label),
					paneIds: state.panes.map((p) => p.paneId),
					canOpenWindow: taskPaneSupports(state, "newWindow"),
				};
				setInfo(res);
				return res;
			} catch {
				return null;
			} finally {
				busyRef.current = false;
			}
		},
		[taskId],
	);

	// Create / close panes and windows from the sheet. The ⌃B prefix is the only
	// other path and is impractical on a phone, so these touch controls are the
	// canonical mobile way to split or open a tmux window. After the action we
	// refresh+zoom immediately (don't wait up to PANE_POLL_MS for the poll) so the
	// freshly-created split / new window's shell shows at once.
	const runManageAction = useCallback(
		async (action: ManageAction) => {
			setSheetOpen(false);
			if (action === "newWindow") {
				await openTmuxWindow(taskId);
			} else if (action === "close") {
				// Closing the only pane tears down the session — confirm first.
				let count = 0;
				try {
					const state = await fetchPaneState(taskId);
					count = state.panes.length;
				} catch {
					count = 0;
				}
				if (count <= 1) {
					let confirmed = false;
					try {
						confirmed = await confirm({
							title: t("tmux.closePaneConfirmTitle"),
							message: t("tmux.closePaneConfirmMessage"),
							confirmLabel: t("tmux.closePaneConfirmLabel"),
							danger: true,
						});
					} catch {
						confirmed = false;
					}
					if (!confirmed) return;
					await runPaneAction(taskId, { kind: "close", force: true }).catch(() => {});
				} else {
					await runPaneAction(taskId, { kind: "close" }).catch(() => {});
				}
			} else {
				await runPaneAction(taskId, { kind: action }).catch(() => {});
			}
			await navigate({ zoom: true });
		},
		[taskId, navigate, t],
	);

	// Poll the layout while mounted (panes appear/vanish outside React — dev
	// server, extra agents). Auto-zoom once on the first multi-pane sighting.
	// `refreshKey` changes when the window switcher moves to another tmux window:
	// treat it like a fresh entry so we immediately re-read AND re-zoom the new
	// window's panes (its zoom state is independent of the previous window's).
	useEffect(() => {
		let cancelled = false;
		zoomedOnEntryRef.current = false;
		const tick = async () => {
			if (cancelled) return;
			const wantZoom = !zoomedOnEntryRef.current;
			const res = await navigate(wantZoom ? { zoom: true } : undefined);
			if (!cancelled && res && res.count > 1) zoomedOnEntryRef.current = true;
		};
		void tick();
		const id = setInterval(tick, PANE_POLL_MS);
		return () => {
			cancelled = true;
			clearInterval(id);
		};
	}, [taskId, navigate, refreshKey]);

	// Horizontal swipe (axis-arbitrated) + horizontal trackpad scroll.
	useEffect(() => {
		const el = wrapRef.current;
		if (!el) return;
		const reduce = prefersReducedMotion();
		let startX = 0;
		let startY = 0;
		let dx = 0;
		let axis: "h" | "v" | null = null;
		let wheelAccum = 0;

		function onStart(e: TouchEvent) {
			if (e.touches.length !== 1) {
				axis = "v"; // multi-touch (pinch/zoom) is never a pane swipe
				return;
			}
			startX = e.touches[0].clientX;
			startY = e.touches[0].clientY;
			dx = 0;
			axis = null;
		}

		function onMove(e: TouchEvent) {
			if (axis === "v" || e.touches.length !== 1) return;
			dx = e.touches[0].clientX - startX;
			const dy = e.touches[0].clientY - startY;
			if (axis === null) {
				if (Math.abs(dx) > SWIPE_DECIDE_PX && Math.abs(dx) > Math.abs(dy) * 1.4) {
					axis = "h";
					// In raw mode TerminalView anchors a drag-selection (mousedown at the
					// start point) once a drag passes its 8px axis check, which can fire
					// before our 10px decide — so a nascent selection may already exist.
					// Collapse it by ending the drag AT THE START point (a mouseup
					// elsewhere — e.g. 0,0 — would select to there) plus a click.
					const canvas = el!.querySelector("canvas");
					if (canvas) {
						const at = { bubbles: true, clientX: startX, clientY: startY } as MouseEventInit;
						canvas.dispatchEvent(new MouseEvent("mouseup", at));
						canvas.dispatchEvent(new MouseEvent("mousedown", at));
						canvas.dispatchEvent(new MouseEvent("mouseup", at));
					}
				} else if (Math.abs(dy) > SWIPE_DECIDE_PX) {
					axis = "v";
					return;
				} else {
					return;
				}
			}
			if (axis === "h") {
				// Ours: stop the canvas from scrolling/selecting under the swipe.
				e.preventDefault();
				e.stopPropagation();
				if (!reduce) {
					setDragDx(Math.max(-SWIPE_FOLLOW_MAX, Math.min(SWIPE_FOLLOW_MAX, dx / 2)));
				}
			}
		}

		function onEnd() {
			if (axis === "h" && Math.abs(dx) > SWIPE_COMMIT_PX && countRef.current > 1) {
				// Swipe left (dx<0) → next pane; swipe right → previous.
				void navigate({ step: dx < 0 ? "next" : "prev", zoom: true });
			}
			axis = null;
			dx = 0;
			setDragDx(0);
		}

		// Two-finger horizontal trackpad scroll (macOS / narrow desktop window).
		function onWheel(e: WheelEvent) {
			if (countRef.current <= 1) return;
			if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return; // vertical → leave for scrollback
			e.preventDefault();
			wheelAccum += e.deltaX;
			if (Math.abs(wheelAccum) >= WHEEL_COMMIT_PX) {
				const step = wheelAccum > 0 ? "next" : "prev";
				wheelAccum = 0;
				void navigate({ step, zoom: true });
			}
		}

		el.addEventListener("touchstart", onStart, { capture: true, passive: true });
		el.addEventListener("touchmove", onMove, { capture: true, passive: false });
		el.addEventListener("touchend", onEnd, { capture: true });
		el.addEventListener("touchcancel", onEnd, { capture: true });
		el.addEventListener("wheel", onWheel, { capture: true, passive: false });
		return () => {
			el.removeEventListener("touchstart", onStart, { capture: true });
			el.removeEventListener("touchmove", onMove, { capture: true });
			el.removeEventListener("touchend", onEnd, { capture: true });
			el.removeEventListener("touchcancel", onEnd, { capture: true });
			el.removeEventListener("wheel", onWheel, { capture: true });
		};
	}, [navigate]);

	// Close the pane dropdown on outside click / Escape.
	useEffect(() => {
		if (!menuOpen) return;
		function onDown(e: MouseEvent) {
			if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
		}
		function onKey(e: KeyboardEvent) {
			if (e.key === "Escape") setMenuOpen(false);
		}
		document.addEventListener("mousedown", onDown);
		document.addEventListener("keydown", onKey);
		return () => {
			document.removeEventListener("mousedown", onDown);
			document.removeEventListener("keydown", onKey);
		};
	}, [menuOpen]);

	function handleKeyDown(e: React.KeyboardEvent) {
		if (e.key === "ArrowLeft") {
			e.preventDefault();
			void navigate({ step: "prev", zoom: true });
		} else if (e.key === "ArrowRight") {
			e.preventDefault();
			void navigate({ step: "next", zoom: true });
		}
	}

	const multi = info.count > 1;
	const active = Math.max(0, Math.min(info.activeIndex, info.count - 1));
	const paneLabel = (i: number) => info.labels[i]?.trim() || t("panePager.pane", { index: String(i + 1) });

	// Touch-sized to match the task summary bar right above it (44px controls).
	const chevronBtn =
		"flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-lg text-fg-3 hover:text-accent hover:bg-raised-hover transition-colors";

	// Show the top bar whenever the session has at least one pane — the manage
	// button (which opens the create/close sheet) must be reachable even on a
	// single-pane window, since that is the common starting state on a phone.
	const showBar = info.count >= 1;

	const manageIconClass = "w-5 h-5 flex-shrink-0";
	const manageActions: { action: ManageAction; labelKey: Parameters<typeof t>[0]; icon: ReactNode; danger?: boolean }[] = [
		{
			action: "splitH",
			labelKey: "tmux.splitHDesc",
			icon: <SplitHIcon className={manageIconClass} />,
		},
		{
			action: "splitV",
			labelKey: "tmux.splitVDesc",
			icon: <SplitVIcon className={manageIconClass} />,
		},
		...(info.canOpenWindow ? [{
			action: "newWindow" as const,
			labelKey: "cheatSheet.newWindow" as const,
			icon: <NewWindowIcon className={manageIconClass} />,
		}] : []),
	];

	return (
		<div
			className="flex-1 min-h-0 flex flex-col isolate"
			role="group"
			aria-roledescription={t("panePager.role")}
			tabIndex={multi ? 0 : -1}
			onKeyDown={handleKeyDown}
		>
			{/* Top bar — pane switcher (‹ prev · named dropdown · next ›) when there
			    are multiple panes, else just the current pane name, plus a "Panes &
			    windows" button that opens the create/close sheet. Never overlaps the
			    terminal and sits at the top, off the on-screen keyboard. */}
			{showBar && (
				<div className="relative z-10 flex-shrink-0 flex items-center gap-1 px-3 py-2 min-h-[3.25rem] border-b border-edge/60 glass-header">
					{multi ? (
					<>
					<button
						type="button"
						onClick={() => setMapOpen(true)}
						aria-label={t("paneMap.open")}
						title={t("paneMap.open")}
						className={chevronBtn}
					>
						<span className="text-base leading-none" style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}>{"\u{F0570}"}</span>
					</button>
					<button
						type="button"
						onClick={() => navigate({ step: "prev", zoom: true })}
						aria-label={t("panePager.prev")}
						title={t("panePager.prev")}
						className={chevronBtn}
					>
						<span className="text-base leading-none" style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}>{"\u{F053}"}</span>
					</button>

					<div ref={menuRef} className="relative flex-1 min-w-0">
						<button
							type="button"
							onClick={() => setMenuOpen((o) => !o)}
							aria-haspopup="listbox"
							aria-expanded={menuOpen}
							aria-label={t("panePager.switchPane")}
							className="w-full h-11 flex items-center justify-center gap-1.5 rounded-lg px-2 text-fg-2 hover:bg-raised-hover transition-colors min-w-0"
						>
							<span className="truncate text-sm font-medium">
								{active + 1}. {paneLabel(active)}
							</span>
							<span className="text-micro leading-none flex-shrink-0 text-fg-muted" style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}>{"\u{F078}"}</span>
						</button>

						{menuOpen && (
							<div
								role="listbox"
								className="absolute left-0 right-0 top-full mt-1 z-50 glass-float rounded-xl shadow-2xl shadow-black/40 border border-edge-active p-1 max-h-64 overflow-auto"
							>
								{Array.from({ length: info.count }, (_, i) => (
									<button
										key={i}
										type="button"
										role="option"
										aria-selected={i === active}
										onClick={() => {
											setMenuOpen(false);
											void navigate({ index: i, zoom: true });
										}}
										className={`w-full flex items-center gap-2 px-2.5 min-h-[2.75rem] rounded-lg text-left text-sm transition-colors ${
											i === active ? "bg-accent/10 text-accent" : "text-fg-2 hover:bg-overlay-hover"
										}`}
									>
										<span className="text-fg-muted tabular-nums w-4 flex-shrink-0">{i + 1}</span>
										<span className="truncate flex-1">{paneLabel(i)}</span>
										{i === active && (
											<span className="flex-shrink-0" style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}>{"\u{F00C}"}</span>
										)}
									</button>
								))}
							</div>
						)}
					</div>

					<button
						type="button"
						onClick={() => navigate({ step: "next", zoom: true })}
						aria-label={t("panePager.next")}
						title={t("panePager.next")}
						className={chevronBtn}
					>
						<span className="text-base leading-none" style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}>{"\u{F054}"}</span>
					</button>
					</>
					) : (
						<span className="flex-1 min-w-0 truncate px-1 text-sm font-medium text-fg-muted">
							{paneLabel(0)}
						</span>
					)}

					<button
						type="button"
						onClick={() => setSheetOpen(true)}
						aria-label={t("panePager.manage")}
						title={t("panePager.manage")}
						className={`tmux-anim ${chevronBtn}`}
					>
						<ManagePanesIcon className="w-[1.375rem] h-[1.375rem]" />
					</button>
				</div>
			)}

			<div ref={wrapRef} data-testid="pane-carousel-surface" className="relative z-0 flex-1 min-h-0 overflow-hidden">
				<div
					className="h-full w-full"
					style={{
						transform: dragDx ? `translateX(${dragDx}px)` : undefined,
						transition: dragDx ? "none" : "transform 150ms ease",
					}}
				>
					{children}
				</div>
			</div>

			<PaneMapSheet
				taskId={taskId}
				open={mapOpen}
				onClose={() => setMapOpen(false)}
				onJump={(paneId) => {
					void navigate({ paneId, zoom: true });
				}}
			/>

			<BottomSheet
				open={sheetOpen}
				onClose={() => setSheetOpen(false)}
				title={t("panePager.manage")}
				testId="pane-manage-sheet"
			>
				<div className="flex flex-col gap-1">
					<div className="px-1 pb-1 text-dense font-semibold uppercase tracking-wider text-fg-muted">
						{t("panePager.create")}
					</div>
					{manageActions.map(({ action, labelKey, icon }) => (
						<button
							key={action}
							type="button"
							onClick={() => void runManageAction(action)}
							className="tmux-anim w-full flex items-center gap-3 min-h-[44px] px-3 rounded-xl text-left text-sm text-fg-2 hover:bg-overlay-hover transition-colors"
						>
							<span className="text-fg-3">{icon}</span>
							<span className="flex-1">{t(labelKey)}</span>
						</button>
					))}

					<div className="my-1 border-t border-edge/60" />

					<button
						type="button"
						onClick={() => void runManageAction("close")}
						className="tmux-anim w-full flex items-center gap-3 min-h-[44px] px-3 rounded-xl text-left text-sm text-danger hover:bg-danger/10 transition-colors"
					>
						<span>
							<ClosePaneIcon className={manageIconClass} />
						</span>
						<span className="flex-1">{t("tmux.closePaneDesc")}</span>
					</button>

					{info.canOpenWindow && (
						<p className="mt-2 px-1 text-micro leading-snug text-fg-muted">
							{t("panePager.windowHint")}
						</p>
					)}
				</div>
			</BottomSheet>
		</div>
	);
}

export default MobilePaneCarousel;
