import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { HARNESS_COLUMN } from "./column";
import { rowWidth } from "./names-fit";

/** The command line keeps this much, or the buttons stand in a row of their own; then the news beside them gets this much, or nothing.
 *  A further `data-row-part` in the bar counts with the buttons. */
const LINE_REM = 20;
const NEWS_REM = 14;
const GAP_REM = 0.75;

export interface SharedRow {
	/** The closed command line and the buttons of the bar stand in one row. */
	shared: boolean;
	/** There the bar has room for its newest news too. */
	news: boolean;
	foldNames: boolean;
	/** The bar holds nothing but its closed buttons. */
	onBare: (bare: boolean) => void;
	/** What runs is one closed line of commands. */
	onLine: (line: boolean) => void;
}

/**
 * What stands between the chat and its message box. Its rows are laid out by the chat itself (`contents`); while the bar
 * is bare and the commands are one line, both share a row. The same elements stay in the same order, so focus stays,
 * and the line, last either way, never moves when a question comes or goes.
 */
export function ChatStack({ apart, children }: { apart: boolean; children: (row: SharedRow) => ReactNode }) {
	const root = useRef<HTMLDivElement>(null);
	const [bare, setBare] = useState(false);
	const [line, setLine] = useState(false);
	const [room, setRoom] = useState<"none" | "icons" | "line" | "news">("none");
	const could = bare && line && !apart;
	const shared = could && room !== "none";
	useLayoutEffect(() => {
		const pane = root.current?.parentElement;
		const bar = root.current?.querySelector<HTMLElement>('[data-testid="harness-dock-row"]');
		if (!could || !pane || !bar) return;
		const look = () => {
			const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
			const padding = 2 * (window.matchMedia("(min-width: 640px)").matches ? 1.5 : 1) * rem;
			const budget = Math.min(pane.clientWidth, 103.75 * rem) - padding - (LINE_REM + GAP_REM) * rem;
			const spare = budget - rowWidth(bar, true);
			if (spare < 0) setRoom(rowWidth(bar, false) <= budget ? "icons" : "none");
			else setRoom(spare < (NEWS_REM + GAP_REM) * rem ? "line" : "news");
		};
		look();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(look);
		observer.observe(pane);
		for (const part of bar.querySelectorAll('[data-row-part]')) observer.observe(part);
		return () => observer.disconnect();
	}, [could]);
	return (
		<div
			ref={root}
			className={shared ? `${HARNESS_COLUMN} flex shrink-0 items-center gap-3 pt-1.5 [container-type:inline-size]` : "contents"}
			data-testid="harness-chat-stack"
			data-chat-stack={shared ? "row" : "rows"}
			data-chat-edge={shared ? "line" : undefined}
		>
			{children({ shared, news: room === "news", foldNames: room === "icons", onBare: setBare, onLine: setLine })}
		</div>
	);
}
