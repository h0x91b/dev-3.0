import { Fragment, useState, useRef, useEffect, useLayoutEffect, useCallback, useId, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { DEV3_AGENT_ID } from "../../shared/dev3-agent";
import type { AgentCheckResult } from "../../shared/types";
import { useOverlayLayer } from "../utils/useOverlayLayer";
import { useReducedMotion } from "../utils/useReducedMotion";
import { OverflowScroll } from "./OverflowScroll";

export interface SelectOption {
	value: string;
	label: string;
	/** When true the option is shown but not selectable; clicking it runs
	 *  `onOptionDisabledClick` instead of selecting (used for gated presets). */
	disabled?: boolean;
	/** Set by `allowCustom` on rows the caller never declared: the typed value and
	 *  an off-list current value. Presentation only — it still commits as itself. */
	custom?: boolean;
	/** Heading this option sits under. A heading renders once, above the first
	 *  option that names it, and is not itself a row: keyboard navigation and the
	 *  listbox's option indices stay untouched. Options carrying the same section
	 *  must be adjacent — the caller owns the order. */
	section?: string;
	/** Draws a separator above this option (e.g. before a trailing action). Like
	 *  `section`, it is not a row: keyboard navigation and indices skip it. */
	divider?: boolean;
	/** Stays listed whatever the filter query, e.g. a trailing action that is the
	 *  way to get what the query did not find. */
	alwaysShow?: boolean;
	/** Extra text the filter matches besides the label, such as a caption the row
	 *  displays next to it. */
	searchText?: string;
}

/** Substring match that ignores case and separators, so "xhigh" finds "X-High". */
function looseIncludes(haystack: string, needle: string): boolean {
	const strip = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
	return haystack.toLowerCase().includes(needle.toLowerCase()) || strip(haystack).includes(strip(needle));
}

/** Lock badge on a gated option. Inline SVG, not a Nerd Font glyph: the icon
 *  face loads with `font-display: swap` and renders as tofu until it arrives. */
function LockIcon() {
	return (
		<svg
			aria-hidden
			className="w-3 h-3 flex-shrink-0"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth={1.8}
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			<rect x="5" y="11" width="14" height="10" rx="2" />
			<path d="M8 11V7a4 4 0 0 1 8 0v4" />
		</svg>
	);
}

function CheckIcon() {
	return (
		<svg
			aria-hidden
			className="w-3.5 h-3.5 flex-shrink-0 text-accent"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth={1.8}
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			<path d="M5 13l4 4L19 7" />
		</svg>
	);
}

interface ListboxProps {
	anchor: HTMLElement;
	panelRef: RefObject<HTMLDivElement | null>;
	triggerRef: RefObject<HTMLElement | null>;
	listboxId: string;
	optionIdFor: (index: number) => string;
	options: SelectOption[];
	value: string;
	activeIndex: number;
	grow?: boolean;
	maxHeight?: string;
	renderOption?: (option: SelectOption, where: "row" | "trigger") => ReactNode;
	privateValues?: boolean;
	blockOptions?: boolean;
	onHover: (index: number) => void;
	onPick: (index: number) => void;
	onDismiss: () => void;
	/** Shown above the rows when only `alwaysShow` rows, or none, are left. */
	emptyLabel?: string;
	/** Filter field rendered inside the panel; focus lives on it while open. */
	search?: {
		query: string;
		placeholder: string;
		/** The field's own name, for the filter input. Falls back to the
		 *  placeholder, which on an examples-style placeholder reads as a list
		 *  of values rather than a name. */
		label?: string;
		inputMode?: "text" | "decimal";
		onQueryChange: (query: string) => void;
		onKeyDown: (e: ReactKeyboardEvent<HTMLInputElement>) => void;
	};
}

/** The portalled `role="listbox"` panel. A separate component so the overlay
 *  layer registers on open and unregisters on close. */
function SelectListbox({
	anchor,
	panelRef,
	triggerRef,
	listboxId,
	optionIdFor,
	options,
	value,
	activeIndex,
	grow,
	maxHeight,
	renderOption,
	privateValues,
	blockOptions,
	onHover,
	onPick,
	onDismiss,
	emptyLabel,
	search,
}: ListboxProps) {
	const reducedMotion = useReducedMotion();
	const [pos, setPos] = useState(() => {
		const rect = anchor.getBoundingClientRect();
		return { top: rect.bottom + 4, left: rect.left, width: rect.width };
	});
	const [measured, setMeasured] = useState(false);
	const [entered, setEntered] = useState(false);

	// Without a filter field focus stays on the trigger (roving
	// `aria-activedescendant`); with one it moves into the panel's input.
	useOverlayLayer(panelRef, { onDismiss, triggerRef, autoFocus: !!search });

	useLayoutEffect(() => {
		const panel = panelRef.current;
		if (!panel) return;
		const a = anchor.getBoundingClientRect();
		// Layout size, not the bounding rect: the entry transition still scales the
		// panel to 0.98 here, and a 2%-narrow reading lets it run into the window edge.
		const height = panel.offsetHeight;
		// A grown panel is wider than the trigger, so the edge check has to use the
		// panel's own width — the trigger's would let it run off screen.
		const width = Math.max(a.width, panel.offsetWidth);
		const pad = 8;
		let top = a.bottom + 4;
		if (top + height > window.innerHeight - pad) {
			const above = a.top - height - 4;
			top = above >= pad ? above : Math.max(pad, window.innerHeight - pad - height);
		}
		let left = a.left;
		if (left + width > window.innerWidth - pad) left = window.innerWidth - width - pad;
		if (left < pad) left = pad;
		setPos({ top, left, width: a.width });
		setMeasured(true);
	}, [anchor, options.length, panelRef]);

	// The pre-measure frame is hidden by opacity alone, so the panel stays
	// measurable; entering one frame later gives the transition a state to run from.
	useEffect(() => {
		if (!measured) return;
		if (reducedMotion) {
			setEntered(true);
			return;
		}
		const id = requestAnimationFrame(() => setEntered(true));
		return () => cancelAnimationFrame(id);
	}, [reducedMotion, measured]);

	// Focus never enters the panel (roving highlight), so `useOverlayLayer`'s own
	// focusout guard can't see the user tabbing away from the trigger.
	useEffect(() => {
		const trigger = triggerRef.current;
		if (!trigger || search) return;
		function onFocusOut(e: FocusEvent) {
			const next = e.relatedTarget as Node | null;
			if (!next || panelRef.current?.contains(next)) return;
			onDismiss();
		}
		trigger.addEventListener("focusout", onFocusOut);
		return () => trigger.removeEventListener("focusout", onFocusOut);
	}, [triggerRef, panelRef, onDismiss, search]);

	useEffect(() => {
		if (activeIndex < 0) return;
		const row = panelRef.current?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`);
		row?.scrollIntoView?.({ block: "nearest" });
	}, [activeIndex, panelRef]);

	const rows = (
		<>
			{options.every((o) => o.alwaysShow) && emptyLabel && (
				<div className="px-3 py-2 text-sm text-fg-muted">{emptyLabel}</div>
			)}
			{options.map((opt, index) => {
				const isSelected = opt.value === value;
				const isActive = index === activeIndex;
				// Rendered above its first option rather than as a row of its own:
				// an unselectable row in a listbox breaks arrow-key counting and
				// reads as an option to a screen reader.
				const heading =
					opt.section && opt.section !== options[index - 1]?.section ? (
						<div
							key={`section-${opt.section}`}
							role="presentation"
							className="px-3 pt-2.5 pb-1 text-micro uppercase tracking-wide text-fg-3"
						>
							{opt.section}
						</div>
					) : null;
				return (
					<Fragment key={opt.value}>
					{opt.divider && index > 0 && <div role="separator" className="my-1 h-px bg-edge" />}
					{heading}
					<button
						type="button"
						role="option"
						id={optionIdFor(index)}
						data-index={index}
						tabIndex={-1}
						aria-selected={isSelected}
						aria-disabled={opt.disabled || undefined}
						data-active={isActive || undefined}
						onMouseDown={(e) => e.preventDefault()}
						onMouseEnter={() => onHover(index)}
						onClick={() => onPick(index)}
						// The active row (keyboard or pointer) is a fill, not a ring: a ring that
						// follows the mouse reads as a stray focus box. Selected stays accent-tinted.
						className={`w-full text-left px-3 py-2 text-sm transition-colors flex items-center gap-2 ${
							opt.disabled
								? `text-fg-muted ${isActive ? "bg-overlay-hover" : "hover:bg-overlay-hover"}`
								: isSelected
									? `${isActive ? "bg-accent/25" : "bg-accent/15"} text-fg font-medium`
									: isActive
										? "bg-overlay-hover text-fg"
										: "text-fg-2 hover:bg-overlay-hover hover:text-fg"
						}`}
					>
						{/* The lock is the option's state, not its content, so it survives a
						    caller's renderOption — a custom row must not silently drop it. */}
						{blockOptions && renderOption && !opt.custom ? <span className="min-w-0 flex-1">{renderOption(opt, "row")}</span> : (
						<OverflowScroll className={privateValues && (!renderOption || opt.custom) ? "flex-1 streamer-private" : "flex-1"} fullText={privateValues ? undefined : opt.label}>
							{renderOption && !opt.custom ? (
								opt.disabled ? (
									<span className="flex items-center gap-1.5 opacity-70">
										{renderOption(opt, "row")}
										<LockIcon />
									</span>
								) : (
									renderOption(opt, "row")
								)
							) : opt.disabled ? (
								<span className="flex items-center gap-1.5 opacity-70">
									{opt.label}
									<LockIcon />
								</span>
							) : (
								opt.label
							)}
						</OverflowScroll>
						)}
						{isSelected && <CheckIcon />}
					</button>
					</Fragment>
				);
			})}
		</>
	);

	const panelClass = `glass-float border border-edge-active rounded-lg shadow-xl shadow-black/50 origin-top ${
		reducedMotion ? "" : "transition-[opacity,transform] duration-150"
	} ${entered ? "opacity-100 scale-100" : "opacity-0 scale-[0.98]"}`;
	// `grow`: the trigger's width is a floor, not the width. A dropdown narrower
	// than its own rows makes every row a two-line block or an ellipsis.
	const panelStyle = grow
		? { position: "fixed" as const, top: pos.top, left: pos.left, minWidth: pos.width, width: "max-content", maxWidth: "min(26rem, 92vw)", zIndex: 9999 }
		: { position: "fixed" as const, top: pos.top, left: pos.left, width: pos.width, zIndex: 9999 };

	if (!search) {
		return createPortal(
			<div ref={panelRef} id={listboxId} role="listbox" style={maxHeight ? { ...panelStyle, maxHeight } : panelStyle} className={`${panelClass} overflow-y-auto overscroll-contain max-h-72`}>
				{rows}
			</div>,
			document.body,
		);
	}

	return createPortal(
		<div ref={panelRef} style={panelStyle} className={panelClass}>
			<div className="p-1.5 border-b border-edge">
				<input
					data-overlay-autofocus
					type="text"
					role="combobox"
					aria-expanded
					aria-controls={listboxId}
					aria-autocomplete="list"
					aria-label={search.label ?? search.placeholder}
					aria-activedescendant={activeIndex >= 0 ? optionIdFor(activeIndex) : undefined}
					value={search.query}
					placeholder={search.placeholder}
					inputMode={search.inputMode}
					spellCheck={false}
					autoComplete="off"
					onChange={(e) => search.onQueryChange(e.target.value)}
					onKeyDown={search.onKeyDown}
					className={`w-full bg-elevated text-fg text-sm rounded-md px-2.5 py-1.5 border border-edge focus:border-accent outline-none placeholder:text-fg-muted${privateValues ? " streamer-private" : ""}`}
				/>
			</div>
			<div id={listboxId} role="listbox" className="overflow-y-auto overscroll-contain max-h-64">
				{rows}
			</div>
		</div>,
		document.body,
	);
}

/** The next highlighted row. With none highlighted (a creatable list while typing), Down starts at the first, Up at the last. */
function stepActive(current: number, step: number, last: number): number {
	if (current === -1) return step > 0 ? 0 : last;
	return Math.min(last, Math.max(0, current + step));
}

function Select({
	id,
	value,
	options,
	onChange,
	renderOption,
	growList,
	maxListHeight,
	onOptionDisabledClick,
	onOpen,
	onClose,
	openSignal = 0,
	searchable,
	inlineSearch,
	matchOn = "labelAndValue",
	allowCustom,
	preferPrefixMatch,
	placeholder,
	searchPlaceholder,
	searchLabel,
	ariaLabel,
	ariaDescribedBy,
	customOptionLabel,
	emptyLabel = "Nothing matches",
	inputMode,
	triggerClassName,
	privateValues,
	blockOptions,
}: {
	id?: string;
	value: string;
	options: SelectOption[];
	onChange: (value: string) => void;
	renderOption?: (option: SelectOption, where: "row" | "trigger") => ReactNode;
	/** Let the open list be wider than the trigger, up to a cap. For a field whose
	 *  rows carry a caption the trigger has no room for. */
	growList?: boolean;
	/** Replaces the open list's 18rem height cap, for a list whose last rows are actions that must stay in view. No effect with a filter field. */
	maxListHeight?: string;
	/** Called when a `disabled` option is clicked (instead of `onChange`). */
	onOptionDisabledClick?: (value: string) => void;
	/** Called each time the list opens. */
	onOpen?: () => void;
	/** Called after the list closed, whether or not something was picked. */
	onClose?: () => void;
	/** Opens the list when it goes up: another control leads here. */
	openSignal?: number;
	/** Show a filter field inside the panel. Implied by `allowCustom`. */
	searchable?: boolean;
	/** The field itself is a text input: typing in it filters the list, which
	 *  then holds only the results. Replaces the in-panel filter field. */
	inlineSearch?: boolean;
	/** What a typed query matches. Use `label` when values are opaque ids
	 *  (UUIDs): matching those lists rows whose names never contain the query. */
	matchOn?: "label" | "labelAndValue";
	/** Let the typed text commit as the value, so a list the app shipped never
	 *  caps what the user can enter (model ids, modes, budgets). */
	allowCustom?: boolean;
	/** For a creatable list where a partial name is rarely meant (AWS profiles):
	 *  while typing, highlight the exact match, else the first row starting with
	 *  the query, so Enter takes it. Typed text still commits when none does. */
	preferPrefixMatch?: boolean;
	/** Trigger text when nothing is selected. */
	placeholder?: string;
	searchPlaceholder?: string;
	/** Accessible name for the filter field. Give it whenever the placeholder
	 *  is a list of example values rather than a name. */
	searchLabel?: string;
	/** Accessible name for the trigger, for a select with no visible <label>
	 *  (a table cell, where the column header names it only visually). */
	ariaLabel?: string;
	/** Id of a hint under the trigger, read out after its name. */
	ariaDescribedBy?: string;
	/** Label of the row that commits the typed text; defaults to the text itself. */
	customOptionLabel?: (query: string) => string;
	emptyLabel?: string;
	inputMode?: "text" | "decimal";
	/** Extra classes for the trigger button, such as a larger touch target. */
	triggerClassName?: string;
	/** Values are the user's own (profile names, paths): blurred in streamer mode wherever they show; a `renderOption` blurs its own parts. */
	privateValues?: boolean;
	/** `renderOption` draws blocks that wrap by themselves, a card per option, not one line of text that scrolls. */
	blockOptions?: boolean;
}) {
	const [open, setOpen] = useState(false);
	const [activeIndex, setActiveIndex] = useState(-1);
	const [query, setQuery] = useState("");
	const buttonRef = useRef<HTMLButtonElement>(null);
	const fieldRef = useRef<HTMLDivElement>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const dropdownRef = useRef<HTMLDivElement>(null);
	const inline = !!inlineSearch;
	const triggerRef = inline ? fieldRef : buttonRef;
	/** Inline field: the input shows the query once the user typed, the selected label otherwise. */
	const [typed, setTyped] = useState(false);
	const reactId = useId();
	const listboxId = `${reactId}-listbox`;
	const optionIdFor = useCallback((index: number) => `${reactId}-option-${index}`, [reactId]);
	const closeList = useCallback(() => setOpen(false), []);
	const withSearch = !!(searchable || allowCustom || inline);
	const declared = options.find((o) => o.value === value);
	/** An off-list current value is a row of its own, so it can read as selected. */
	const currentCustom: SelectOption | undefined = !declared && value && allowCustom
		? { value, label: value, custom: true }
		: undefined;
	const trimmed = query.trim();
	// Each field on its own: joined, "sope" would find "Opus" + "OpenRouter" across the seam.
	const textMatches = (o: SelectOption, needle: string) =>
		[o.label, matchOn === "label" ? undefined : o.value, o.searchText].some((f) => !!f && looseIncludes(f, needle));
	const matches = (o: SelectOption, needle: string) => !!o.alwaysShow || textMatches(o, needle);
	const filtered = withSearch && trimmed ? options.filter((o) => matches(o, trimmed)) : options;
	const typedIsNew = !!(allowCustom && trimmed) &&
		!options.some((o) => o.value === trimmed || o.label.toLowerCase() === trimmed.toLowerCase());
	const rowOptions: SelectOption[] = [
		...(currentCustom && !trimmed ? [currentCustom] : []),
		...filtered,
		...(typedIsNew ? [{ value: trimmed, label: customOptionLabel ? customOptionLabel(trimmed) : trimmed, custom: true }] : []),
	];
	const selectedIndex = rowOptions.findIndex((o) => o.value === value);
	/** Where the selection sits once the query is empty again. */
	const unfilteredSelectedIndex = (currentCustom ? [currentCustom, ...options] : options).findIndex((o) => o.value === value);
	const selected = declared ?? currentCustom;

	/** Row to highlight for a fresh query: a creatable list highlights nothing
	 *  unless `preferPrefixMatch` finds a row the query names. */
	function typingActiveIndex(q: string): number {
		const needle = q.trim().toLowerCase();
		const rows = withSearch && needle ? options.filter((o) => matches(o, needle)) : options;
		// Only a row the query names is highlighted: Enter never runs one merely kept by `alwaysShow`.
		if (!allowCustom) return needle ? rows.findIndex((o) => textMatches(o, needle)) : rows.findIndex((o) => !o.alwaysShow);
		if (!preferPrefixMatch) return -1;
		const names = (o: SelectOption) => [o.value.toLowerCase(), o.label.toLowerCase()];
		const exact = rows.findIndex((o) => names(o).includes(needle));
		return exact >= 0 ? exact : rows.findIndex((o) => names(o).some((n) => n.startsWith(needle)));
	}

	const seeding = useRef(false);
	/** The seed typed so far, which `query` state has not caught up with mid-burst. */
	const seedText = useRef("");
	useEffect(() => {
		seeding.current = false;
	}, [open]);

	function openList(index = Math.max(unfilteredSelectedIndex, 0)) {
		setQuery("");
		setTyped(false);
		setActiveIndex(index);
		setOpen(true);
		onOpen?.();
	}

	const seenSignal = useRef(openSignal);
	useEffect(() => {
		if (openSignal === seenSignal.current) return;
		seenSignal.current = openSignal;
		openList();
		// eslint-disable-next-line react-hooks/exhaustive-deps -- once per signal
	}, [openSignal]);
	const highlighted = useRef<string | undefined>(undefined);
	useEffect(() => {
		highlighted.current = rowOptions[activeIndex]?.value;
		// eslint-disable-next-line react-hooks/exhaustive-deps -- the row the user is on, not what slid under its index
	}, [activeIndex, open, query]);
	// Value and options may still be on their way when the list opens: Enter must take the row that was highlighted, never its neighbour.
	const rowKeys = rowOptions.map((o) => o.value).join("\n");
	const seenValue = useRef(value);
	const seenQuery = useRef(query);
	useEffect(() => {
		const moved = seenValue.current !== value;
		const typing = seenQuery.current !== query;
		seenValue.current = value;
		seenQuery.current = query;
		// Typing places the highlight itself, and a list that highlights nothing keeps to that.
		if (!open || typing || (activeIndex < 0 && !moved && !trimmed)) return;
		const kept = moved && !trimmed ? -1 : rowOptions.findIndex((o) => o.value === highlighted.current);
		const next = kept >= 0 ? kept : trimmed ? typingActiveIndex(query) : selectedIndex;
		setActiveIndex(next);
		highlighted.current = rowOptions[next]?.value;
		// eslint-disable-next-line react-hooks/exhaustive-deps -- only when the value or the rows change under an open list
	}, [value, rowKeys, query]);
	const wasOpen = useRef(false);
	useEffect(() => {
		if (wasOpen.current && !open) onClose?.();
		wasOpen.current = open;
		// eslint-disable-next-line react-hooks/exhaustive-deps -- once per close
	}, [open]);

	/** Returns false when there was no row to commit, so the list stays open. */
	function commitOption(index: number): boolean {
		const opt = rowOptions[index];
		if (!opt) return false;
		setOpen(false);
		if (opt.disabled) {
			onOptionDisabledClick?.(opt.value);
			return true;
		}
		onChange(opt.value);
		return true;
	}

	function commitFromQuery(): boolean {
		// Nothing was arrowed to: take what the user typed when it is a value
		// of its own, and only otherwise fall back to the first row. Loose
		// matching means "5.5" still lists the shipped "5", and committing
		// that instead of the typed amount silently changes the value.
		const typedRow = typedIsNew ? rowOptions.findIndex((o) => o.custom && o.value === trimmed) : -1;
		const fallback = typedRow >= 0
			? typedRow
			: rowOptions.findIndex((o) => (trimmed ? textMatches(o, trimmed) : !o.alwaysShow));
		return commitOption(activeIndex >= 0 ? activeIndex : fallback);
	}

	function handleInlineChange(text: string) {
		setQuery(text);
		setTyped(true);
		// An emptied field highlights the selection again, so Enter keeps it
		// instead of taking the first row. While typing, the in-panel rule
		// applies: a creatable list highlights nothing.
		if (!text.trim()) setActiveIndex(unfilteredSelectedIndex);
		else setActiveIndex(typingActiveIndex(text));
		if (!open) {
			setOpen(true);
			onOpen?.();
		}
	}

	function handleInlineKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
		switch (e.key) {
			case "ArrowDown":
			case "ArrowUp":
				e.preventDefault();
				if (!open) return openList();
				moveActive(e.key === "ArrowDown" ? 1 : -1);
				return;
			case "Enter":
				e.preventDefault();
				if (!open) return openList();
				// Emptied field, nothing highlighted: keep the current value.
				if (!trimmed && activeIndex === -1) return setOpen(false);
				commitFromQuery();
				return;
			case "Tab":
				setOpen(false);
		}
	}

	function moveActive(step: number) {
		setActiveIndex((i) => stepActive(i, step, rowOptions.length - 1));
	}

	function handleSearchKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
		switch (e.key) {
			case "ArrowDown":
			case "ArrowUp":
				e.preventDefault();
				moveActive(e.key === "ArrowDown" ? 1 : -1);
				return;
			case "Home":
			case "End":
				if (rowOptions.length === 0) return;
				e.preventDefault();
				setActiveIndex(e.key === "Home" ? 0 : rowOptions.length - 1);
				return;
			case "Enter":
				e.preventDefault();
				// Nothing to pick: the list stays open, so typing stays in its field.
				if (commitFromQuery()) buttonRef.current?.focus();
				return;
			case "Tab":
				setOpen(false);
		}
	}

	function handleKeyDown(e: ReactKeyboardEvent<HTMLButtonElement>) {
		if (rowOptions.length === 0 && !withSearch) return;
		const last = rowOptions.length - 1;
		switch (e.key) {
			case "ArrowDown":
			case "ArrowUp": {
				e.preventDefault();
				if (!open) return openList();
				const step = e.key === "ArrowDown" ? 1 : -1;
				setActiveIndex((i) => stepActive(i, step, last));
				return;
			}
			case "Home":
				if (!open) return;
				e.preventDefault();
				setActiveIndex(0);
				return;
			case "End":
				if (!open) return;
				e.preventDefault();
				setActiveIndex(last);
				return;
			case "Enter":
			case " ":
				e.preventDefault();
				if (!open) return openList();
				commitOption(activeIndex);
				return;
			default: {
				if (e.key.length !== 1 || e.altKey || e.ctrlKey || e.metaKey) return;
				// With a filter field the panel's input owns typing: a key on the closed trigger opens it, seeded.
				if (withSearch) {
					if (open) return;
					e.preventDefault();
					// Keys landing before the panel's field takes focus extend the seed instead of replacing it.
					if (seeding.current) {
						seedText.current += e.key;
						setQuery((q) => q + e.key);
					} else {
						seeding.current = true;
						seedText.current = e.key;
						openList();
						setQuery(e.key);
					}
					setActiveIndex(allowCustom ? -1 : typingActiveIndex(seedText.current));
					return;
				}
				const match = rowOptions.findIndex((o) => o.label.toLowerCase().startsWith(e.key.toLowerCase()));
				if (match === -1) return;
				e.preventDefault();
				if (open) setActiveIndex(match);
				else openList(match);
			}
		}
	}

	useEffect(() => {
		function handleClick(e: MouseEvent) {
			const target = e.target as Node;
			if (
				triggerRef.current && !triggerRef.current.contains(target) &&
				(!dropdownRef.current || !dropdownRef.current.contains(target))
			) {
				setOpen(false);
			}
		}
		if (open) document.addEventListener("mousedown", handleClick);
		return () => document.removeEventListener("mousedown", handleClick);
	}, [open, triggerRef]);

	const chevron = (
		<svg
			className={`w-3.5 h-3.5 text-fg-3 flex-shrink-0 transition-transform duration-150 ${open ? "rotate-180" : ""}`}
			viewBox="0 0 12 12"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.8"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			<polyline points="2,4 6,8 10,4" />
		</svg>
	);

	return (
		<div className="relative w-full">
			{inline ? (
				<div
					ref={fieldRef}
					onClick={(e) => {
						if (e.target !== e.currentTarget) return;
						inputRef.current?.focus();
						if (!open) openList();
					}}
					className={`w-full flex items-center justify-between gap-2 bg-elevated text-fg text-sm rounded-lg px-3 py-1.5 border transition-colors cursor-text ${
						open ? "border-accent" : "border-edge hover:border-edge-active focus-within:border-accent"
					}${triggerClassName ? ` ${triggerClassName}` : ""}`}
				>
					<input
						id={id}
						ref={inputRef}
						type="text"
						role="combobox"
						aria-label={ariaLabel}
						aria-describedby={ariaDescribedBy}
						aria-expanded={open}
						aria-controls={listboxId}
						aria-autocomplete="list"
						aria-activedescendant={open && activeIndex >= 0 ? optionIdFor(activeIndex) : undefined}
						value={open && typed ? query : (selected?.label ?? "")}
						placeholder={open && typed ? (searchPlaceholder ?? placeholder) : placeholder}
						inputMode={inputMode}
						spellCheck={false}
						autoComplete="off"
						// Selected text, so the first key typed replaces the current label.
						onFocus={(e) => e.currentTarget.select()}
						onClick={(e) => {
							if (open) return;
							openList();
							e.currentTarget.select();
						}}
						onChange={(e) => handleInlineChange(e.target.value)}
						onKeyDown={handleInlineKeyDown}
						// The field's own border shows focus; the global ring would draw a second box inside it.
						className="flex-1 min-w-0 bg-transparent text-fg outline-none focus-visible:outline-none placeholder:text-fg-muted"
					/>
					<button
						type="button"
						tabIndex={-1}
						aria-hidden
						onMouseDown={(e) => e.preventDefault()}
						onClick={() => {
							inputRef.current?.focus();
							if (open) return setOpen(false);
							openList();
							inputRef.current?.select();
						}}
						className="flex-shrink-0"
					>
						{chevron}
					</button>
				</div>
			) : (
			<button
				id={id}
				ref={buttonRef}
				type="button"
				// With a filter field the panel's input is the combobox; the trigger
				// is then only the thing that opens it.
				role={withSearch ? undefined : "combobox"}
				aria-label={ariaLabel}
				aria-describedby={ariaDescribedBy}
				aria-haspopup="listbox"
				aria-expanded={open}
				aria-controls={listboxId}
				aria-activedescendant={!withSearch && open && activeIndex >= 0 ? optionIdFor(activeIndex) : undefined}
				onClick={() => (open ? setOpen(false) : openList())}
				onKeyDown={handleKeyDown}
				className={`w-full flex items-center justify-between gap-2 bg-elevated text-fg text-sm rounded-lg px-3 py-1.5 border transition-colors outline-none text-left ${
					open ? "border-accent" : "border-edge hover:border-edge-active"
				}${triggerClassName ? ` ${triggerClassName}` : ""}`}
			>
				{blockOptions && renderOption && selected && !selected.custom ? <span className="min-w-0 flex-1">{renderOption(selected, "trigger")}</span> : <OverflowScroll
					className={selected ? (privateValues && (!renderOption || selected.custom) ? "streamer-private" : "") : "text-fg-muted"}
					fullText={selected && privateValues ? undefined : (selected?.label ?? placeholder)}
				>
					{selected
						? (renderOption && !selected.custom ? renderOption(selected, "trigger") : selected.label)
						: (placeholder ?? "")}
				</OverflowScroll>}
				{chevron}
			</button>
			)}

			{open && triggerRef.current && (
				<SelectListbox
					anchor={triggerRef.current}
					panelRef={dropdownRef}
					triggerRef={triggerRef}
					listboxId={listboxId}
					optionIdFor={optionIdFor}
					options={rowOptions}
					value={value}
					activeIndex={activeIndex}
					grow={growList}
					maxHeight={maxListHeight}
					renderOption={renderOption}
					privateValues={privateValues}
					blockOptions={blockOptions}
					onHover={setActiveIndex}
					onPick={commitOption}
					onDismiss={closeList}
					emptyLabel={withSearch && (trimmed || rowOptions.length === 0) ? emptyLabel : undefined}
					search={withSearch && !inline ? {
						query,
						placeholder: searchPlaceholder ?? "Filter…",
						label: searchLabel,
						inputMode,
						// A creatable field highlights nothing while typing: pre-highlighting
						// the first match makes Enter take a shipped option over the value
						// the user is in the middle of writing.
						onQueryChange: (q) => { setQuery(q); setActiveIndex(q.trim() ? typingActiveIndex(q) : allowCustom ? -1 : 0); },
						onKeyDown: handleSearchKeyDown,
					} : undefined}
				/>
			)}
		</div>
	);
}

export default Select;

/** Shared renderOption callback: a red "Not Installed" badge for unavailable agents, and what dev3's own agent is under its name in the list. */
export function useAgentRenderOption(availability: AgentCheckResult[], notInstalledLabel: string, ownAgentLine: string): (opt: SelectOption, where: "row" | "trigger") => ReactNode {
	return useCallback((opt: SelectOption, where: "row" | "trigger") => {
		if (where === "row" && opt.value === DEV3_AGENT_ID) {
			return (
				<span className="flex flex-col">
					<span className="font-semibold text-accent-emphasis">{opt.label}</span>{" "}
					<span className="text-fg-2 text-micro">{ownAgentLine}</span>
				</span>
			);
		}
		const avail = availability.find((a) => a.agentId === opt.value);
		const notInstalled = avail && !avail.installed;
		return (
			<span className="flex items-center gap-2">
				{opt.label}
				{notInstalled && (
					<span className="text-danger text-micro font-medium opacity-80">
						{notInstalledLabel}
					</span>
				)}
			</span>
		);
	}, [availability, notInstalledLabel, ownAgentLine]);
}
