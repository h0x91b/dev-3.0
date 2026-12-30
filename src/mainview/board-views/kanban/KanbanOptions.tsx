import { useMemo } from "react";
import type { Context } from "cordis";
import { getBoardColumns, laneKey, type TaskStatus } from "../../../shared/types";
import { statusKey, useT } from "../../i18n";
import { useColumnCollapse } from "../../hooks/useColumnCollapse";
import { useStatusColors } from "../../hooks/useStatusColors";
import { useBoard } from "../react";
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
	const isSpaceBoard = board.scope.kind === "space";
	const narrow = board.formFactor === "narrow";
	const collapseState = useColumnCollapse(isSpaceBoard ? `space-${board.scope.id}` : board.scope.id);
	const [layout, setLayout] = useKanbanLayout(board);

	const lanes = board.columns({ includeOccupied: true });
	const project = isSpaceBoard ? undefined : board.projects()[0];
	const customStatusLabels = project?.customStatusLabels ?? {};

	// Default order for this project (no stored columnOrder) to detect when Reset order applies.
	const defaultOrder = useMemo(() => {
		if (!project) return null;
		const occupiedStatuses = new Set<TaskStatus>();
		for (const task of board.scopeTasks()) occupiedStatuses.add(task.status);
		return getBoardColumns([{ ...project, columnOrder: undefined }], { occupiedStatuses }).map(laneKey);
	}, [project, board]);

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
				<fieldset>
					<div className="mb-1.5 flex items-center justify-between gap-2 px-1">
						<legend className="text-xs font-medium text-fg-3">{t("boardKanban.columnWidth")}</legend>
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
									onClick={() => setLayout(withDefaultColumnWidth(layout, preset.width))}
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
				</fieldset>
			)}

			<fieldset>
				<div className="mb-1.5 flex items-center justify-between gap-2 px-1">
					<legend className="text-xs font-medium text-fg-3">{t("boardKanban.columns")}</legend>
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
					{lanes.map((slot) => {
						const colId = laneKey(slot);
						const label = slot.type === "builtin"
							? customStatusLabels[slot.status] || t(statusKey(slot.status))
							: slot.col.name;
						const color = slot.type === "builtin"
							? statusColors[slot.status]
							: slot.col.color ?? statusColors.todo;
						const collapsed = narrow ? collapseState.isUserCollapsed(colId) : collapseState.isCollapsed(colId);
						const overrideWidth = !narrow ? layout.columnWidths?.[colId] : undefined;
						return (
							<div key={colId} className="flex items-center gap-1 rounded-md hover:bg-overlay-hover">
								<label className="flex min-h-8 min-w-0 flex-1 cursor-pointer items-center gap-2 px-1.5 text-sm text-fg-2">
									<input
										type="checkbox"
										className="accent-accent"
										checked={!collapsed}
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
										onClick={() => setLayout(withColumnWidth(layout, colId, null))}
										title={t("boardKanban.resetColumnWidth", { name: label })}
										aria-label={t("boardKanban.resetColumnWidth", { name: label })}
										className="mr-1 rounded px-1.5 py-0.5 text-dense font-mono text-fg-muted hover:bg-raised-hover hover:text-fg transition-colors"
									>
										{overrideWidth}px
									</button>
								)}
							</div>
						);
					})}
				</div>
			</fieldset>
		</div>
	);
}
