import { useId, useMemo } from "react";
import type { Context } from "cordis";
import { getBoardColumns, laneKey, type TaskStatus } from "../../../shared/types";
import { statusKey, useT } from "../../i18n";
import { useColumnCollapse } from "../../hooks/useColumnCollapse";
import { useStatusColors } from "../../hooks/useStatusColors";
import { useBoard } from "../react";
import { eligibleCarouselLaneIds } from "./carousel-lanes";
import {
	COLUMN_WIDTH_PRESETS,
	baseColumnWidth,
	hasCustomWidths,
	useKanbanLayout,
	withColumnWidth,
	withDefaultColumnWidth,
	withoutCustomColumnWidths,
} from "./kanban-layout";

const PRESET_LABELS = {
	compact: "boardKanban.widthCompact",
	default: "boardKanban.widthDefault",
	wide: "boardKanban.widthWide",
} as const;

/**
 * Kanban's "View options": board-wide column width presets, per-column collapse
 * toggles, and one-click resets for custom widths or custom column order.
 */
export function KanbanOptions(_props: { ctx: Context }) {
	const t = useT();
	const board = useBoard();
	const statusColors = useStatusColors();
	const widthHeadingId = useId();
	const columnsHeadingId = useId();
	const isSpaceBoard = board.scope.kind === "space";
	const narrow = board.formFactor === "narrow";
	const collapseState = useColumnCollapse(isSpaceBoard ? `space-${board.scope.id}` : board.scope.id);
	const [layout, setLayout] = useKanbanLayout(board);

	const lanes = board.columns({ includeOccupied: true });
	const scopeTasks = board.scopeTasks();
	const displayTasks = board.tasks();
	const project = isSpaceBoard ? undefined : board.projects()[0];
	const customStatusLabels = project?.customStatusLabels ?? {};

	// Default order for this project (no stored columnOrder) to detect when Reset order applies.
	// Matches BoardHost's occupiedStatuses calculation: tasks in a valid custom column do not
	// force their underlying built-in status column to render.
	const defaultOrder = useMemo(() => {
		if (!project) return null;
		const validCustomIds = new Set((project.customColumns ?? []).map((c) => c.id));
		const occupiedStatuses = new Set<TaskStatus>();
		for (const task of scopeTasks) {
			if (task.customColumnId && validCustomIds.has(task.customColumnId)) continue;
			occupiedStatuses.add(task.status);
		}
		return getBoardColumns([{ ...project, columnOrder: undefined }], { occupiedStatuses }).map(laneKey);
	}, [project, scopeTasks]);

	const currentOrder = lanes.map(laneKey);
	const hasCustomOrder = defaultOrder !== null && (
		defaultOrder.length !== currentOrder.length
		|| defaultOrder.some((id, index) => currentOrder[index] !== id)
	);

	const activeBaseWidth = baseColumnWidth(layout);
	const customWidthsActive = hasCustomWidths(layout);

	return (
		<div data-testid="board-kanban-options" className="flex flex-col gap-3">
			{!narrow && (
				<div role="group" aria-labelledby={widthHeadingId}>
					<div className="mb-1.5 flex items-center justify-between gap-2 px-1">
						<span id={widthHeadingId} className="text-xs font-medium text-fg-3">{t("boardKanban.columnWidth")}</span>
						{customWidthsActive && (
							<button
								type="button"
								onClick={() => setLayout(withoutCustomColumnWidths())}
								data-testid="board-kanban-reset-widths"
								className="text-xs text-accent hover:text-accent-emphasis transition-colors"
							>
								{t("boardKanban.resetWidths")}
							</button>
						)}
					</div>
					<div className="grid grid-cols-3 gap-1 rounded-lg bg-raised p-0.5">
						{COLUMN_WIDTH_PRESETS.map((preset) => {
							const selected = activeBaseWidth === preset.width;
							return (
								<button
									key={preset.id}
									type="button"
									aria-pressed={selected}
									onClick={() => setLayout((current) => withDefaultColumnWidth(current, preset.width))}
									data-testid={`board-kanban-width-${preset.id}`}
									className={`min-h-7 rounded-md px-2 text-xs font-medium transition-[color,background-color,transform] duration-150 motion-safe:active:scale-[0.96] ${
										selected
											? "bg-elevated text-fg shadow-sm"
											: "text-fg-3 hover:text-fg hover:bg-overlay-hover"
									}`}
								>
									{t(PRESET_LABELS[preset.id])}
								</button>
							);
						})}
					</div>
				</div>
			)}

			<div role="group" aria-labelledby={columnsHeadingId}>
				<div className="mb-1.5 flex items-center justify-between gap-2 px-1">
					<span id={columnsHeadingId} className="text-xs font-medium text-fg-3">{t("boardKanban.columns")}</span>
					{hasCustomOrder && defaultOrder && (
						<button
							type="button"
							onClick={() => void board.reorderColumns(defaultOrder)}
							data-testid="board-kanban-reset-order"
							className="text-xs text-accent hover:text-accent-emphasis transition-colors"
						>
							{t("boardKanban.resetOrder")}
						</button>
					)}
				</div>
				<div className="flex flex-col max-h-64 overflow-y-auto">
					{(() => {
						const eligibleIds = narrow
							? eligibleCarouselLaneIds(lanes, displayTasks, board.visibility())
							: null;
						const expandedCount = eligibleIds
							? lanes.filter((slot) => eligibleIds.has(laneKey(slot)) && !collapseState.isUserCollapsed(laneKey(slot))).length
							: lanes.length;
						return lanes.map((slot) => {
						const colId = laneKey(slot);
						const label = slot.type === "builtin"
							? customStatusLabels[slot.status] || t(statusKey(slot.status))
							: slot.col.name;
						const color = slot.type === "builtin"
							? statusColors[slot.status]
							: slot.col.color ?? statusColors.todo;
						const collapsed = narrow ? collapseState.isUserCollapsed(colId) : collapseState.isCollapsed(colId);
						const overrideWidth = !narrow ? layout.columnWidths?.[colId] : undefined;
						const lastVisibleOnNarrow = narrow && !!eligibleIds?.has(colId) && !collapsed && expandedCount <= 1;
						return (
							<div key={colId} className="flex items-center gap-1 rounded-md hover:bg-overlay-hover">
								<label className={`flex min-h-8 min-w-0 flex-1 items-center gap-2 px-1.5 text-sm text-fg-2 ${lastVisibleOnNarrow ? "cursor-not-allowed opacity-60" : "cursor-pointer"}`}>
									<input
										type="checkbox"
										className="accent-accent"
										checked={!collapsed}
										disabled={lastVisibleOnNarrow}
										onChange={() => collapseState.setCollapsed(colId, !collapsed)}
										data-testid={`board-kanban-col-toggle-${colId}`}
									/>
									<span
										aria-hidden
										className="h-2 w-2 flex-shrink-0 rounded-full"
										style={{ background: color }}
									/>
									<span className="truncate">{label}</span>
								</label>
								{overrideWidth !== undefined && (
									<button
										type="button"
										onClick={() => setLayout((current) => withColumnWidth(current, colId, null))}
										title={t("boardKanban.resetColumnWidth", { name: label })}
										aria-label={t("boardKanban.resetColumnWidth", { name: label })}
										className="mr-1 rounded px-1.5 py-0.5 text-dense font-mono text-fg-muted hover:bg-raised-hover hover:text-fg transition-colors"
									>
										{overrideWidth}px
									</button>
								)}
							</div>
						);
						});
					})()}
				</div>
			</div>
		</div>
	);
}
