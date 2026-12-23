import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { fuzzyRank } from "../utils/fuzzyMatch";
import { useFocusTrap } from "../utils/useFocusTrap";
import { useEscapeClaim } from "../hooks/useEscapeClaim";

/** Render text with the fuzzy-matched characters emphasized. */
export function HighlightedText({ text, indices }: { text: string; indices: number[] }) {
	if (indices.length === 0) return <>{text}</>;
	const hit = new Set(indices);
	return (
		<>
			{text.split("").map((ch, i) =>
				hit.has(i) ? (
					<span key={i} className="text-accent font-semibold">
						{ch}
					</span>
				) : (
					<span key={i}>{ch}</span>
				),
			)}
		</>
	);
}

interface PaletteShellProps<T> {
	/** Candidate items, already scoped/ordered by the caller. */
	items: T[];
	/** Stable React key for an item. */
	getKey: (item: T) => string;
	/** Text the fuzzy matcher ranks on and the row highlights. */
	getText: (item: T) => string;
	/** Optional wider haystack for matching only (e.g. name + space names).
	 *  Must start with `getText`'s value so highlight indices stay aligned. */
	getSearchText?: (item: T) => string;
	onSelect: (item: T) => void;
	onClose: () => void;
	placeholder: string;
	ariaLabel: string;
	hint: string;
	noResults: string;
	testId?: string;
	/** Optional trailing content per row (shortcut badge, category, …). */
	renderItemRight?: (item: T, index: number, query: string) => React.ReactNode;
	/** Extra classes for a row's label — used to blur a masked (sensitive) row. */
	getTextClassName?: (item: T) => string;
	/** Optional content above the input (e.g. a mode switcher strip). */
	header?: React.ReactNode;
	/** Controlled query. When omitted, the shell owns the query internally. */
	query?: string;
	onQueryChange?: (query: string) => void;
	/**
	 * Override the default `fuzzyRank` filtering/ordering (e.g. a token-DSL
	 * matcher). Must return the surviving items with the indices to highlight in
	 * `getText`. When omitted, the shell fuzzy-ranks on `getSearchText ?? getText`.
	 */
	filterRank?: (query: string, items: T[]) => { item: T; indices: number[] }[];
	/** Called on Tab / Shift+Tab (dir +1 / -1). Enables an in-palette mode switch. */
	onTab?: (dir: 1 | -1) => void;
}

/**
 * Shared command-palette overlay: portal, click-outside, fuzzy-filtered list,
 * keyboard navigation (↑/↓ wrap, Enter commits, Esc closes, optional Tab mode
 * switch), and matched-char highlighting. The ⇧⌘K/J/L navigation palette
 * (GoToPalette) and the ⇧⌘P action palette (CommandPaletteModal) render on top of it.
 */
export function PaletteShell<T>({
	items,
	getKey,
	getText,
	getSearchText,
	onSelect,
	onClose,
	placeholder,
	ariaLabel,
	hint,
	noResults,
	testId,
	renderItemRight,
	getTextClassName,
	header,
	query: controlledQuery,
	onQueryChange,
	filterRank,
	onTab,
}: PaletteShellProps<T>) {
	const [innerQuery, setInnerQuery] = useState("");
	const query = controlledQuery ?? innerQuery;
	const setQuery = onQueryChange ?? setInnerQuery;
	const [index, setIndex] = useState(0);
	const trapRef = useFocusTrap<HTMLDivElement>();
	useEscapeClaim();

	const results = useMemo(
		() =>
			filterRank
				? filterRank(query, items)
				: fuzzyRank(query, items, getSearchText ?? getText).map((r) => ({ item: r.item, indices: r.indices })),
		[filterRank, query, items, getText, getSearchText],
	);

	// Keep the selection within bounds whenever the result set shrinks/grows.
	const selected = results.length === 0 ? -1 : Math.min(index, results.length - 1);

	function commit(i: number) {
		const target = results[i];
		if (target) onSelect(target.item);
	}

	function handleKeyDown(e: React.KeyboardEvent) {
		if (e.key === "Escape") {
			e.preventDefault();
			e.stopPropagation();
			onClose();
		} else if (e.key === "ArrowDown") {
			e.preventDefault();
			if (results.length > 0) setIndex((selected + 1) % results.length);
		} else if (e.key === "ArrowUp") {
			e.preventDefault();
			if (results.length > 0) setIndex((selected - 1 + results.length) % results.length);
		} else if (e.key === "Enter") {
			e.preventDefault();
			commit(selected);
		} else if (e.key === "Tab" && onTab) {
			// Tab is the mode switch. useFocusTrap sees it first (capture phase) and may
			// move focus to the strip; the host remounts the shell per mode, and the new
			// input's autoFocus takes focus back.
			e.preventDefault();
			e.stopPropagation();
			onTab(e.shiftKey ? -1 : 1);
		}
	}

	return createPortal(
		<div
			className="fixed inset-0 z-[60] flex items-start justify-center bg-black/50 glass-scrim pt-[15vh]"
			onMouseDown={(e) => {
				if (e.target === e.currentTarget) onClose();
			}}
			data-testid={testId}
		>
			<div
				ref={trapRef}
				tabIndex={-1}
				className="glass-dialog border border-edge rounded-2xl shadow-2xl w-[34rem] max-w-[calc(100vw-2rem)] max-h-[60vh] flex flex-col overflow-hidden outline-none"
				role="dialog"
				aria-modal="true"
				aria-label={ariaLabel}
			>
				<div className="px-3 pt-3 pb-2 border-b border-edge">
					{header}
					{/* biome-ignore lint/a11y/noAutofocus: command palette is opened on demand by a shortcut */}
					<input
						autoFocus
						type="text"
						value={query}
						onChange={(e) => {
							setQuery(e.target.value);
							setIndex(0);
						}}
						onKeyDown={handleKeyDown}
						placeholder={placeholder}
						className="w-full bg-base border border-edge rounded-lg px-3 py-2 text-fg text-sm placeholder:text-fg-muted focus:border-edge-active"
						aria-label={placeholder}
					/>
				</div>

				<div className="flex-1 min-h-0 overflow-y-auto p-2 flex flex-col gap-1" role="listbox">
					{results.length === 0 ? (
						<p className="text-fg-muted text-sm px-2 py-3 text-center">{noResults}</p>
					) : (
						results.map((r, i) => {
							const isSelected = i === selected;
							return (
								<button
									key={getKey(r.item)}
									type="button"
									role="option"
									aria-selected={isSelected}
									ref={(el) => {
										if (el && isSelected) el.scrollIntoView({ block: "nearest" });
									}}
									onMouseEnter={() => setIndex(i)}
									onClick={() => commit(i)}
									className={`flex items-center justify-between gap-3 w-full text-left px-2.5 py-2 rounded-lg transition-colors ${
										isSelected ? "bg-accent/15" : "hover:bg-overlay-hover"
									}`}
								>
									<span className={`text-fg text-sm truncate min-w-0 ${getTextClassName?.(r.item) ?? ""}`}>
										<HighlightedText text={getText(r.item)} indices={r.indices} />
									</span>
									{renderItemRight?.(r.item, i, query.trim())}
								</button>
							);
						})
					)}
				</div>

				<div className="px-4 py-2 border-t border-edge text-fg-muted text-xs">{hint}</div>
			</div>
		</div>,
		document.body,
	);
}
