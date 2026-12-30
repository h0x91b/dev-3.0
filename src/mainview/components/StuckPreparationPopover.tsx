import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { STUCK_PREPARATION_THRESHOLD_MS, type PreparingStage, type Task } from "../../shared/types";
import { useT } from "../i18n";
import { TaskSeqLink } from "./TaskSeqLink";
import { api } from "../rpc";
import { hasEscapeClaims } from "../escape-claims";
import { preparingLabels } from "./TaskPreparingView";

const TICK_INTERVAL_MS = 5_000;
const ANCHOR_POLL_MS = 250;
const POPOVER_WIDTH = 352;
/** Until the popover is measured. */
const POPOVER_FALLBACK_HEIGHT = 240;
const POPOVER_GAP = 12;
const POPOVER_MARGIN = 8;

function isDarwin(): boolean {
	const p = (navigator.platform || "").toLowerCase();
	return p.includes("mac") || p.includes("darwin");
}

/** The steps in which a git process works on the repository. */
const GIT_STAGES: readonly PreparingStage[] = ["fetching-origin", "creating-worktree"];

/** One preparation of one task: a closed window stays closed for all its steps, a new attempt may show it again. */
function preparationKey(task: Task): string {
	return `${task.id}:${task.runtimeState?.runId ?? ""}`;
}

function pickStuckTask(
	tasks: Task[],
	now: number,
	dismissed: ReadonlySet<string>,
	thresholdMs: number = STUCK_PREPARATION_THRESHOLD_MS,
): Task | null {
	let oldest: Task | null = null;
	let oldestStartedAt = Infinity;
	for (const task of tasks) {
		if (task.preparing !== true) continue;
		if (!task.preparingStage || !GIT_STAGES.includes(task.preparingStage)) continue;
		if (!task.preparingStartedAt) continue;
		if (dismissed.has(preparationKey(task))) continue;
		const startedAt = Date.parse(task.preparingStartedAt);
		if (!Number.isFinite(startedAt)) continue;
		const elapsed = now - startedAt;
		if (elapsed < thresholdMs) continue;
		if (startedAt < oldestStartedAt) {
			oldestStartedAt = startedAt;
			oldest = task;
		}
	}
	return oldest;
}

interface PopoverPosition {
	top: number;
	left: number;
}

/** The task's card or row on screen; the popover's own content also carries the id. */
function findAnchor(taskId: string): DOMRect | null {
	for (const el of document.querySelectorAll(`[data-task-id="${CSS.escape(taskId)}"]`)) {
		if (el.closest("[data-stuck-preparation-popover]") || el.checkVisibility?.() === false) continue;
		return el.getBoundingClientRect();
	}
	return null;
}

function computePosition(rect: DOMRect, height: number): PopoverPosition {
	const viewportWidth = window.innerWidth;
	const viewportHeight = window.innerHeight;

	let left = rect.right + POPOVER_GAP;
	let top = rect.top;

	const fitsRight = left + POPOVER_WIDTH + POPOVER_MARGIN <= viewportWidth;
	if (!fitsRight) {
		const leftCandidate = rect.left - POPOVER_GAP - POPOVER_WIDTH;
		if (leftCandidate >= POPOVER_MARGIN) {
			left = leftCandidate;
		} else {
			// Fall back to below the card, clamped below.
			top = rect.bottom + POPOVER_GAP;
			left = rect.left;
		}
	}
	// The card itself may be in a column scrolled out of view.
	left = Math.max(POPOVER_MARGIN, Math.min(left, viewportWidth - POPOVER_WIDTH - POPOVER_MARGIN));

	// Vertical clamp.
	const maxTop = viewportHeight - height - POPOVER_MARGIN;
	if (top > maxTop) top = Math.max(POPOVER_MARGIN, maxTop);
	if (top < POPOVER_MARGIN) top = POPOVER_MARGIN;

	return { top, left };
}

interface StuckPreparationPopoverProps {
	tasks: Task[];
	/** Test seam — when provided, skips the RPC fetch. */
	thresholdMsOverride?: number;
	/** Test seam — bypasses the navigator.platform check. */
	forcePlatformMac?: boolean;
}

function StuckPreparationPopover({ tasks, thresholdMsOverride, forcePlatformMac }: StuckPreparationPopoverProps) {
	const t = useT();
	const [dismissed, setDismissed] = useState<Set<string>>(() => new Set());
	const [now, setNow] = useState<number>(() => Date.now());
	const [thresholdMs, setThresholdMs] = useState<number>(
		thresholdMsOverride ?? STUCK_PREPARATION_THRESHOLD_MS,
	);
	const [position, setPosition] = useState<PopoverPosition | null>(null);
	const [cancelling, setCancelling] = useState(false);
	const [accessGranted, setAccessGranted] = useState<boolean | null>(null);
	const panelRef = useRef<HTMLDivElement>(null);
	const mac = useMemo(() => forcePlatformMac ?? isDarwin(), [forcePlatformMac]);
	const lastFetchedThreshold = useRef(false);

	useEffect(() => {
		if (!mac) return;
		if (thresholdMsOverride !== undefined) return;
		if (lastFetchedThreshold.current) return;
		lastFetchedThreshold.current = true;
		let cancelled = false;
		let pending: Promise<{ ms: number }> | null = null;
		try {
			pending = api.request.getStuckPreparationThresholdMs();
		} catch {
			// Older builds without the RPC, or tests that omit the mock.
		}
		pending
			?.then((res) => {
				if (cancelled) return;
				if (typeof res?.ms === "number" && res.ms > 0) {
					setThresholdMs(res.ms);
				}
			})
			.catch(() => {
				// Keep the default constant — best-effort fetch.
			});
		return () => {
			cancelled = true;
		};
	}, [mac, thresholdMsOverride]);

	useEffect(() => {
		if (!mac) return;
		const id = setInterval(() => setNow(Date.now()), TICK_INTERVAL_MS);
		return () => clearInterval(id);
	}, [mac]);

	const stuck = useMemo(() => {
		if (!mac) return null;
		return pickStuckTask(tasks, now, dismissed, thresholdMs);
	}, [mac, tasks, now, dismissed, thresholdMs]);
	const stuckId = stuck?.id ?? null;
	const stuckKey = stuck ? preparationKey(stuck) : null;

	const dismiss = useCallback((key: string) => {
		setDismissed((prev) => new Set(prev).add(key));
	}, []);

	useEffect(() => {
		if (!stuckKey) return;
		let current = true;
		api.request.hasFullDiskAccess().then(
			({ granted }) => { if (current) setAccessGranted(granted); },
			() => { if (current) setAccessGranted(false); },
		);
		return () => { current = false; };
	}, [stuckKey]);

	const updatePosition = useCallback(() => {
		const rect = stuckId ? findAnchor(stuckId) : null;
		const next = rect ? computePosition(rect, panelRef.current?.offsetHeight ?? POPOVER_FALLBACK_HEIGHT) : null;
		setPosition((prev) => (prev && next && prev.top === next.top && prev.left === next.left ? prev : next));
	}, [stuckId]);

	useEffect(() => {
		updatePosition();
		if (!stuckId) return;
		const id = setInterval(updatePosition, ANCHOR_POLL_MS);
		window.addEventListener("resize", updatePosition);
		window.addEventListener("scroll", updatePosition, true);
		return () => {
			clearInterval(id);
			window.removeEventListener("resize", updatePosition);
			window.removeEventListener("scroll", updatePosition, true);
		};
	}, [stuckId, updatePosition]);

	const shown = mac && stuck !== null && position !== null && accessGranted !== null;

	// Its real height is known only once it is on screen.
	useLayoutEffect(() => {
		if (shown) updatePosition();
	}, [shown, updatePosition]);

	// Nobody opened this window, so Escape is its own only with the focus in it or nowhere: a terminal,
	// a message box or an open dialog keeps the key.
	useEffect(() => {
		if (!shown || !stuckKey) return;
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || hasEscapeClaims()) return;
			const focused = document.activeElement;
			if (focused && focused !== document.body && !panelRef.current?.contains(focused)) return;
			event.preventDefault();
			event.stopImmediatePropagation();
			dismiss(stuckKey);
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, [shown, stuckKey, dismiss]);

	if (!shown || !stuckKey) return null;

	async function handleOpenSettings() {
		try {
			await api.request.openSystemSettings({ pane: "fullDiskAccess" });
		} catch {
			// Best effort — Electrobun openExternal is fire-and-forget.
		}
		dismiss(stuckKey!);
	}

	async function handleCancel() {
		if (cancelling) return;
		setCancelling(true);
		try {
			await api.request.cancelTaskPreparation({
				taskId: stuck!.id,
				projectId: stuck!.projectId,
			});
		} catch {
			// Surface nothing — the popover dismisses regardless so the user
			// is not blocked; the underlying task state stream will reflect
			// whatever happened on the backend.
		}
		dismiss(stuckKey!);
		setCancelling(false);
	}

	const taskTitle = stuck.title || stuck.id.slice(0, 8);

	return createPortal(
		<div
			key={stuckKey}
			ref={panelRef}
			data-stuck-preparation-popover="true"
			role="dialog"
			aria-labelledby="stuck-prep-popover-title"
			className="fixed z-50 max-w-[calc(100vw-1rem)] rounded-2xl border border-edge-active glass-float shadow-2xl shadow-black/40"
			style={{ top: position.top, left: position.left, width: POPOVER_WIDTH }}
		>
			<div className="flex items-start gap-3 pl-4 pr-2 pt-3 pb-3 border-b border-edge">
				<div className="min-w-0 flex-1 pt-1">
					<div id="stuck-prep-popover-title" className="text-sm font-semibold text-fg text-balance">
						{t("stuckPrep.popoverTitle", { stage: preparingLabels(stuck, t).stage })}
					</div>
					<div className="text-xs text-fg-3 truncate mt-0.5">
						<TaskSeqLink seq={stuck.seq} projectId={stuck.projectId} taskId={stuck.id} label={taskTitle} appearance="title" hint={taskTitle} />
					</div>
				</div>
				<button
					type="button"
					onClick={() => dismiss(stuckKey)}
					aria-label={t("common.close")}
					data-testid="stuck-prep-popover-close"
					className="grid size-8 shrink-0 place-items-center rounded-lg text-fg-3 hover:bg-overlay-hover hover:text-fg active:scale-[0.96] transition-[color,background-color,scale]"
				>
					<svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
						<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
					</svg>
				</button>
			</div>

			<div className="space-y-2 px-4 py-3 text-xs text-fg-2 leading-relaxed" data-testid="stuck-prep-popover-body">
				{accessGranted ? (
					<p>{t("stuckPrep.popoverBodyAccessGranted")}</p>
				) : (
					<>
						<p>{t("stuckPrep.popoverBody")}</p>
						<p>{t("stuckPrep.popoverAccessHint")}</p>
						<button
							type="button"
							onClick={handleOpenSettings}
							data-testid="stuck-prep-popover-open-settings"
							className="font-medium text-accent hover:text-accent-emphasis transition-colors"
						>
							{t("stuckPrep.popoverOpenSettings")}
						</button>
					</>
				)}
			</div>

			<div className="flex items-center justify-between gap-2 pl-2 pr-4 pb-4">
				<button
					type="button"
					onClick={handleCancel}
					disabled={cancelling}
					data-testid="stuck-prep-popover-cancel"
					className="px-2 py-1.5 text-xs text-fg-3 hover:text-danger hover:bg-danger/10 disabled:opacity-60 disabled:cursor-not-allowed rounded-lg active:scale-[0.96] transition-[color,background-color,scale]"
				>
					{t("stuckPrep.popoverCancel")}
				</button>
				<button
					type="button"
					onClick={() => dismiss(stuckKey)}
					data-testid="stuck-prep-popover-keep-waiting"
					className="px-3 py-1.5 text-xs font-medium text-white bg-accent-fill hover:bg-accent-fill-hover rounded-lg active:scale-[0.96] transition-[background-color,scale]"
				>
					{t("stuckPrep.popoverKeepWaiting")}
				</button>
			</div>
		</div>,
		document.body,
	);
}

export default StuckPreparationPopover;
