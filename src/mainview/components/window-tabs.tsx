/**
 * The tmux window tab and what hangs off it: rename, close, context menu, keyboard
 * and the `+` button. Shared by the terminal's own window bar (`TerminalWindowNav`)
 * and the task's mixed row (`TaskTabs`).
 */
import { Fragment, useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent, type MouseEventHandler } from "react";
import { createPortal } from "react-dom";
import type { TmuxWindowEntry } from "../../shared/types";
import { useT, type TFunction } from "../i18n";
import { closeTmuxWindow, renameTmuxWindow } from "../terminal-window-nav";
import { WINDOW_NAME_MAX } from "../../shared/window-name";
import { toast } from "../toast";
import Tooltip from "./Tooltip";
import { getDecorationCrashVersion, getTerminalTabDecorationRegistry, placeTerminalTabDecorations, subscribeDecorationCrashes } from "../terminal-tab-decorations/registry";
import { TerminalTabDecorations } from "../terminal-tab-decorations/TerminalTabDecorations";
import { groupMenuRows, runMenuItem, useMenuSlotEntries } from "../plugins/menu-rows";
import { getTerminalWindowMenuRegistry, TERMINAL_WINDOW_MENU_GROUPS, type TerminalWindowMenuItem, type TerminalWindowMenuScope } from "../terminal-window-menu/registry";

/** A control over the tab's edge. Invisible, it must take no tap: without hover it would close or rename blindly. */
const REVEALED_ON_HOVER = "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 [@media(hover:none)]:hidden";

export function tabClass(selected: boolean): string {
	return `relative flex-shrink-0 h-6 min-w-0 rounded-lg flex items-center gap-1.5 text-xs font-medium transition-[background-color,color,box-shadow] duration-150 ease-out focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent ${
		selected ? "bg-accent/15 text-fg shadow-[inset_0_0_0_1px_rgb(var(--accent)/0.3)]" : "text-fg-3 hover:text-fg-2 hover:bg-elevated"
	}`;
}

/** The name a user gave the window wins; else the caller's `title` for it, else its own label. */
export function windowName(w: TmuxWindowEntry, t: TFunction, title?: string): string {
	return w.customName || automaticWindowName(w, t, title);
}

/** What the window is called when nobody named it — what clearing a rename brings back. */
function automaticWindowName(w: TmuxWindowEntry, t: TFunction, title?: string): string {
	return title || w.label || t("windowPager.window", { index: String(w.index) });
}

/** The decorations' labels sit where their glyphs do: after the home state, before the pane count. */
function windowStateText(w: TmuxWindowEntry, decorationLabels: readonly string[], t: TFunction, home: boolean, agentWorking: boolean, agentWaiting: boolean): string {
	const parts: string[] = [];
	if (home) parts.push(agentWorking ? t("windowNav.homeWorking") : agentWaiting ? t("windowNav.homeWaiting") : t("windowNav.home"));
	parts.push(...decorationLabels.filter(Boolean));
	if (w.panes > 1) parts.push(t.plural("windowNav.panes", w.panes));
	return parts.join(" · ");
}

interface WindowMenuState {
	window: TmuxWindowEntry;
	x: number;
	y: number;
	/** Focus returns here when the menu is dismissed. */
	opener: HTMLElement;
}

/**
 * What one tab list shares between its window tabs. `selected` names the tab on
 * screen, so the list scrolls to it. The list may hold other tabs too: arrows
 * move over all of them, everything else acts on window tabs only.
 */
export function useWindowTabStrip({ taskId, windows, closable, selected }: { taskId: string; windows: TmuxWindowEntry[]; closable: boolean; selected: string | undefined }) {
	const t = useT();
	const listRef = useRef<HTMLDivElement>(null);
	const decorationRegistry = getTerminalTabDecorationRegistry();
	const decorationEntries = useSyncExternalStore(decorationRegistry.subscribe, decorationRegistry.list);
	// A crashed decoration leaves every tab, and its label every tab's name, at once rather than on the next poll.
	useSyncExternalStore(subscribeDecorationCrashes, getDecorationCrashVersion);
	const [menu, setMenu] = useState<WindowMenuState | null>(null);
	const [editing, setEditing] = useState<{ windowId: string; width: number } | null>(null);

	useEffect(() => {
		const el = listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
		el?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
	}, [selected]);

	const tabOf = (windowId: string) => listRef.current?.querySelector<HTMLElement>(`[role="tab"][data-window-id="${windowId}"]`) ?? null;
	const failed = (err: unknown) => toast.error(t("panes.actionFailed", { error: String(err) }), { taskId });

	const close = (w: TmuxWindowEntry) => {
		// Offering to close a window the host keeps would be a dead control.
		if (!closable) return;
		void closeTmuxWindow(taskId, w.windowId, t).catch(failed);
	};
	// The field takes the tab's own width (never narrower than a short name), so the row does not jump.
	const startRename = (w: TmuxWindowEntry) => {
		const width = tabOf(w.windowId)?.getBoundingClientRect().width ?? 0;
		setEditing({ windowId: w.windowId, width });
	};
	const finishRename = (w: TmuxWindowEntry, name: string | null, refocus: boolean) => {
		setEditing(null);
		if (name !== null) void renameTmuxWindow(taskId, w.windowId, name).catch(failed);
		// A blur means the user already put focus somewhere else.
		if (refocus) requestAnimationFrame(() => tabOf(w.windowId)?.focus());
	};

	// Roving focus: arrows move between tabs, Enter/Space switches (manual
	// activation — switching repaints the whole view, so focus alone must not).
	function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
		const tabs = [...(listRef.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])];
		const at = tabs.indexOf(document.activeElement as HTMLElement);
		if (at < 0) return;
		const target = windows.find((w) => w.windowId === tabs[at].dataset.windowId);
		if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
			if (target) {
				e.preventDefault();
				const r = tabs[at].getBoundingClientRect();
				setMenu({ window: target, x: r.left, y: r.bottom, opener: tabs[at] });
			}
			return;
		}
		if (e.key === "F2") {
			if (target) {
				e.preventDefault();
				startRename(target);
			}
			return;
		}
		if (e.key === "Delete" || e.key === "Backspace") {
			if (target) {
				e.preventDefault();
				close(target);
			}
			return;
		}
		let to = -1;
		if (e.key === "ArrowRight") to = (at + 1) % tabs.length;
		else if (e.key === "ArrowLeft") to = (at - 1 + tabs.length) % tabs.length;
		else if (e.key === "Home") to = 0;
		else if (e.key === "End") to = tabs.length - 1;
		if (to < 0) return;
		e.preventDefault();
		tabs[to].focus();
	}

	const openMenu = (w: TmuxWindowEntry) => (e: MouseEvent<HTMLButtonElement>) => {
		e.preventDefault();
		setMenu({ window: w, x: e.clientX, y: e.clientY, opener: e.currentTarget });
	};

	return { taskId, listRef, closable, decorationEntries, menu, dismissMenu: () => setMenu(null), editing, close, startRename, finishRename, onKeyDown, openMenu };
}

export type WindowTabStrip = ReturnType<typeof useWindowTabStrip>;

/** One window's tab; `window.active` is what draws it selected. */
export function WindowTab({
	strip,
	window: w,
	unseen,
	title,
	home,
	agentWorking = false,
	agentWaiting = false,
	badge,
	id,
	controls,
	className = "",
	onSelect,
}: {
	strip: WindowTabStrip;
	window: TmuxWindowEntry;
	unseen: boolean;
	/** What the window is called while nobody named it, ahead of its own label. */
	title?: string;
	/** Draw the agent's mark and state: this is the home window of an agent that leads the task. */
	home: boolean;
	agentWorking?: boolean;
	agentWaiting?: boolean;
	badge?: string;
	id?: string;
	controls?: string;
	className?: string;
	onSelect: (w: TmuxWindowEntry) => void;
}) {
	const t = useT();
	const { closable } = strip;
	const scope = { window: w, unseen };
	const decorations = placeTerminalTabDecorations(strip.decorationEntries, t, scope);
	const name = windowName(w, t, title);
	const state = windowStateText(w, decorations.map((d) => d.label), t, home, agentWorking, agentWaiting);
	const accessibleName = [name, badge, state].filter(Boolean).join(", ");

	if (strip.editing?.windowId === w.windowId) {
		return (
			<WindowRenameField
				id={id}
				window={w}
				width={strip.editing.width}
				automaticName={automaticWindowName(w, t, title)}
				onDone={(value, refocus) => strip.finishRename(w, value, refocus)}
				t={t}
			/>
		);
	}
	return (
		<div role="presentation" className="group relative flex-shrink-0 flex">
			<Tooltip content={name} detail={state || undefined} placement="bottom">
				<button
					type="button"
					role="tab"
					id={id}
					aria-controls={controls}
					aria-selected={w.active}
					aria-label={accessibleName}
					tabIndex={w.active ? 0 : -1}
					data-window-id={w.windowId}
					data-window-name={name}
					onClick={() => onSelect(w)}
					onDoubleClick={() => strip.startRename(w)}
					onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }}
					onAuxClick={(e) => { if (e.button === 1) strip.close(w); }}
					onContextMenu={strip.openMenu(w)}
					className={`${tabClass(w.active)} max-w-[14rem] pl-2 ${closable ? "pr-6" : "pr-2"} ${className}`}
				>
					{/* The leading glyph steps aside for the rename pencil, which takes its slot — the tab never changes width. */}
					<span aria-hidden="true" className="flex-shrink-0 transition-opacity duration-150 ease-out group-hover:opacity-0 group-focus-within:opacity-0 [@media(hover:none)]:!opacity-100">
						{home ? <HomeGlyph working={agentWorking} /> : <span className={`tabular-nums ${w.active ? "text-accent" : "text-fg-muted"}`}>{w.index}</span>}
					</span>
					<span aria-hidden="true" className="truncate">{name}</span>
					{badge && <span aria-hidden="true" className={TAB_BADGE}>{badge}</span>}
					<TerminalTabDecorations entries={decorations.map((d) => d.entry)} scope={scope} />
				</button>
			</Tooltip>
			{/* Keyboard users rename with F2 and close with Delete on the focused tab; these are the pointer paths. */}
			<button
				type="button"
				tabIndex={-1}
				aria-label={t("windowNav.rename", { name })}
				title={t("windowNav.rename", { name })}
				data-window-rename-button={w.windowId}
				onClick={() => strip.startRename(w)}
				className={`absolute left-1 top-1/2 -translate-y-1/2 w-4 h-4 rounded-md flex items-center justify-center ${REVEALED_ON_HOVER} transition-[opacity,background-color,color,scale] duration-150 ease-out active:scale-[0.96] ${
					w.active ? "text-accent hover:bg-accent/20" : "text-fg-muted hover:text-fg hover:bg-elevated-hover"
				}`}
			>
				<svg aria-hidden="true" viewBox="0 0 12 12" className="w-2.5 h-2.5" fill="none" stroke="currentColor" strokeWidth={1.3} strokeLinecap="round" strokeLinejoin="round"><path d="M7.6 2.4l2 2M2.5 9.5l.5-2.2 5.3-5.3a1 1 0 0 1 1.4 0l.6.6a1 1 0 0 1 0 1.4L5 9.3z" /></svg>
			</button>
			{closable && (
				<TabCloseButton
					label={t("windowNav.close", { name })}
					selected={w.active}
					tabIndex={-1}
					data-window-close={w.windowId}
					onClick={() => strip.close(w)}
				/>
			)}
		</div>
	);
}

export const TAB_BADGE = "flex-shrink-0 rounded bg-elevated px-1.5 text-micro font-medium text-fg-2";

/** The × inside a tab; its tab keeps `pr-6` free for it. */
export function TabCloseButton({ label, selected, tabIndex, onClick, "data-window-close": windowId }: {
	label: string;
	selected: boolean;
	tabIndex?: number;
	onClick: MouseEventHandler<HTMLButtonElement>;
	"data-window-close"?: string;
}) {
	return (
		<button
			type="button"
			tabIndex={tabIndex}
			aria-label={label}
			title={label}
			data-window-close={windowId}
			onClick={onClick}
			className={`absolute right-1 top-1/2 -translate-y-1/2 w-4 h-4 rounded-md flex items-center justify-center transition-[opacity,background-color,color,scale] duration-150 ease-out active:scale-[0.96] ${
				selected ? "opacity-100 text-accent hover:bg-accent/20" : `${REVEALED_ON_HOVER} text-fg-muted hover:text-fg hover:bg-elevated-hover`
			}`}
		>
			<svg aria-hidden="true" viewBox="0 0 12 12" className="w-2.5 h-2.5" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round"><path d="M3 3l6 6M9 3l-6 6" /></svg>
		</button>
	);
}

/** Right after the last window tab, like the tmux bar's own +; it lands on the new window. */
export function NewWindowButton({ onClick, className = "" }: { onClick: () => void; className?: string }) {
	const t = useT();
	return (
		<Tooltip content={t("tmux.newWindowDesc")} placement="bottom">
			<button
				type="button"
				aria-label={t("tmux.newWindowDesc")}
				data-window-new=""
				onClick={onClick}
				className={`flex-shrink-0 ml-0.5 w-6 h-6 rounded-full border border-edge flex items-center justify-center text-fg-3 hover:text-fg hover:bg-elevated hover:border-edge-active transition-[background-color,border-color,color,scale] duration-150 ease-out active:scale-[0.96] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent ${className}`}
			>
				<svg aria-hidden="true" viewBox="0 0 12 12" className="w-3 h-3" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round"><path d="M6 2.5v7M2.5 6h7" /></svg>
			</button>
		</Tooltip>
	);
}

/** Right-click (or ⇧F10) menu on a window: switch to it, rename it, or close it. */
export function WindowTabMenu({ strip, onSelect }: { strip: WindowTabStrip; onSelect: (w: TmuxWindowEntry) => void }) {
	return strip.menu ? <WindowMenu state={strip.menu} strip={strip} onSelect={onSelect} /> : null;
}

function WindowMenu({ state, strip, onSelect }: { state: WindowMenuState; strip: WindowTabStrip; onSelect: (w: TmuxWindowEntry) => void }) {
	const t = useT();
	const menuRef = useRef<HTMLDivElement>(null);
	const w = state.window;
	const registry = getTerminalWindowMenuRegistry();
	const entries = useMenuSlotEntries(registry, true);
	const scope: TerminalWindowMenuScope = { window: w, taskId: strip.taskId, closable: strip.closable, t, select: () => onSelect(w), rename: () => strip.startRename(w), close: () => strip.close(w) };

	useEffect(() => {
		menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
	}, []);

	const dismiss = (restoreFocus: boolean) => {
		strip.dismissMenu();
		if (restoreFocus) state.opener.focus();
	};
	const run = (item: TerminalWindowMenuItem) => {
		dismiss(false);
		runMenuItem("terminalWindowMenu", item.id, item.run, scope);
	};

	function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
		const items = [...(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
		const at = items.indexOf(document.activeElement as HTMLElement);
		if (e.key === "Escape" || e.key === "Tab") {
			e.preventDefault();
			dismiss(true);
		} else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
			e.preventDefault();
			const step = e.key === "ArrowDown" ? 1 : -1;
			items[(at + step + items.length) % items.length]?.focus();
		}
	}

	const itemClass = "w-full text-left px-3 py-1.5 text-xs transition-colors focus-visible:outline-none";
	return createPortal(
		<>
			<div
				className="fixed inset-0 z-[10000]"
				onClick={() => dismiss(false)}
				onContextMenu={(e) => {
					e.preventDefault();
					dismiss(false);
				}}
			/>
			<div
				ref={menuRef}
				role="menu"
				aria-label={state.opener.dataset.windowName}
				onKeyDown={onKeyDown}
				className="fixed z-[10001] min-w-[10rem] rounded-lg border border-edge glass-float py-1 shadow-2xl"
				style={{ top: state.y, left: state.x }}
			>
				{groupMenuRows("terminalWindowMenu", entries, scope, TERMINAL_WINDOW_MENU_GROUPS).map((group, groupIndex) => (
					<Fragment key={group[0].key}>
						{groupIndex > 0 && <div className="my-1 border-t border-edge" />}
						{group.map(({ item, key, label }) => (
							<button
								key={key}
								type="button"
								role="menuitem"
								onClick={() => run(item)}
								className={`${itemClass} ${item.danger ? "text-danger hover:bg-danger/10 focus:bg-danger/10" : "text-fg-2 hover:bg-overlay-hover hover:text-fg focus:bg-overlay-hover focus:text-fg"}`}
							>
								{label}
							</button>
						))}
					</Fragment>
				))}
			</div>
		</>,
		document.body,
	);
}

/**
 * The tab turned into its own name field. Enter or leaving the field keeps the
 * text, Esc drops it; an empty field hands the window back to automatic naming,
 * which the placeholder shows.
 */
function WindowRenameField({
	id,
	window: w,
	width,
	automaticName,
	onDone,
	t,
}: {
	/** The tab's id, kept on its current name while the field stands in: a panel may be labelled by it. */
	id?: string;
	window: TmuxWindowEntry;
	width: number;
	automaticName: string;
	onDone: (name: string | null, refocus: boolean) => void;
	t: TFunction;
}) {
	const inputRef = useRef<HTMLInputElement>(null);
	const doneRef = useRef(false);
	const finish = (name: string | null, refocus: boolean) => {
		if (doneRef.current) return;
		doneRef.current = true;
		// Confirming the name it already had must not pin an automatic name in place.
		onDone(name !== null && name.trim() === (w.customName ?? automaticName) ? null : name, refocus);
	};

	useEffect(() => {
		inputRef.current?.focus();
		inputRef.current?.select();
	}, []);

	return (
		<div data-window-rename={w.windowId} className="relative flex-shrink-0 flex" style={{ width: Math.max(width, 128) }}>
			<span id={id} className="sr-only">{w.customName ?? automaticName}</span>
			<input
				ref={inputRef}
				type="text"
				defaultValue={w.customName ?? automaticName}
				placeholder={automaticName}
				maxLength={WINDOW_NAME_MAX}
				aria-label={t("windowNav.renameField")}
				spellCheck={false}
				autoComplete="off"
				onKeyDown={(e) => {
					e.stopPropagation();
					if (e.key === "Enter") {
						e.preventDefault();
						finish(e.currentTarget.value, true);
					} else if (e.key === "Escape") {
						e.preventDefault();
						finish(null, true);
					}
				}}
				onBlur={(e) => finish(e.currentTarget.value, false)}
				className="w-full h-6 px-2 rounded-lg bg-base text-fg text-xs font-medium placeholder:text-fg-muted"
			/>
		</div>
	);
}

function HomeGlyph({ working }: { working: boolean }) {
	return (
		<span aria-hidden="true" className={`leading-none ${working ? "motion-safe:animate-pulse" : ""}`}>
			✦
		</span>
	);
}
