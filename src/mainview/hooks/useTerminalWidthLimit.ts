import { useCallback, useEffect, useState } from "react";
import {
	lastCellWidth,
	rememberCellWidth,
	rememberSideBySide,
	TERMINAL_LINE_LIMIT,
	terminalWidthState,
	useKnownSideBySide,
	useTerminalFullWidth,
	type TerminalAreaChrome,
} from "../terminal-width";
import type { TerminalFitMetrics } from "../TerminalView";

/**
 * Decides one task terminal's sheet width from the area it sits in and the cell
 * width its TerminalViews report. `key` names the reporting view (a native pane id).
 */
export function useTerminalWidthLimit({ taskId, sideBySide: reading, chrome, liveKeys }: {
	taskId: string;
	/** Undefined for tmux, whose tab row remembers it, and until the first native layout lands. */
	sideBySide: boolean | undefined;
	chrome: TerminalAreaChrome;
	/** The views mounted now; an unmounted pane's last report must not count. */
	liveKeys: readonly string[];
}) {
	const fullWidth = useTerminalFullWidth();
	const known = useKnownSideBySide(taskId);
	const sideBySide = reading ?? known;
	useEffect(() => {
		if (reading !== undefined) rememberSideBySide(taskId, reading);
	}, [taskId, reading]);
	const [cellWidth, setCellWidth] = useState(lastCellWidth);
	const [foreignKeys, setForeignKeys] = useState<ReadonlySet<string>>(() => new Set());
	const [areaWidth, setAreaWidth] = useState<number | null>(null);

	const areaRef = useCallback((node: HTMLDivElement | null) => {
		if (!node) return;
		// A hidden terminal measures 0; it keeps the last width so it comes back already sized.
		const measure = () => { if (node.clientWidth > 0) setAreaWidth(node.clientWidth); };
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(node);
		return () => observer.disconnect();
	}, []);

	const reportFit = useCallback((key: string, metrics: TerminalFitMetrics) => {
		rememberCellWidth(metrics.cellWidth);
		setCellWidth(metrics.cellWidth);
		setForeignKeys((prev) => {
			if (prev.has(key) === metrics.foreignGrid) return prev;
			const next = new Set(prev);
			if (metrics.foreignGrid) next.add(key);
			else next.delete(key);
			return next;
		});
	}, []);

	const foreignGrid = liveKeys.some((key) => foreignKeys.has(key));
	return {
		...terminalWidthState({ fullWidth, sideBySide, foreignGrid, cellWidth, areaWidth, chrome }),
		fullWidth,
		/** For `TerminalView`: holds even while the sheet is released for a foreign grid. */
		maxColumns: fullWidth || sideBySide ? undefined : TERMINAL_LINE_LIMIT,
		areaRef,
		reportFit,
	};
}
