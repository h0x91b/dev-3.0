import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useT } from "../i18n";
import type { FavoriteChip } from "../utils/agentPicker";
import type { HarnessThinkingLevel } from "../../shared/harness-conversation";
import { effortLabelKey } from "../harness/effort-labels";
import { useOverlayLayer } from "../utils/useOverlayLayer";
import { useReducedMotion } from "../utils/useReducedMotion";

interface FavoritesMenuProps {
	/** Ordered, resolved favorite chips (may be empty — the Save row still shows). */
	chips: FavoriteChip[];
	/** Current picker selection, so the matching row reads as active. */
	activeAgentId: string | null;
	activeConfigId: string | null;
	/** dev3's Effort row value; a row is active only when its saved effort matches too. */
	activeEffort?: HarnessThinkingLevel | null;
	/** The current pick's account; a favorite that names none is active on any, unless another names this one. */
	activeAccount?: string | null;
	/** What the user calls a favorite's account. */
	accountName?: (chip: FavoriteChip) => string | null;
	/** Whether the current combo is itself a favorite (drives the top toggle row). */
	currentIsFavorite: boolean;
	/** Whether the current selection can be saved (a provider + mode are chosen). */
	canSaveCurrent: boolean;
	/** Add/remove the CURRENT combo (the top toggle row). Keeps the menu open. */
	onToggleCurrent: () => void;
	/** Apply a favorite to THIS picker (its resolved configId and saved effort). */
	onApply: (chip: FavoriteChip) => void;
	/** Remove a favorite from storage (its original stored configId). */
	onRemove: (chip: FavoriteChip) => void;
	onClose: () => void;
	anchorEl: HTMLElement;
	/** The control that opened the menu; focus landing there counts as "inside"
	 *  so re-clicking the trigger toggles instead of closing then reopening. */
	triggerRef?: RefObject<HTMLElement | null>;
}

/** Nerd Font star — filled (favorited) / outline (not). Crisp + theme-colored,
 *  unlike the thin unicode ☆ (see decision 125). Shared by the menu's Save row
 *  and the picker's column trigger so the glyph/escape logic lives in one place. */
export function StarGlyph({ filled, className = "" }: { filled: boolean; className?: string }) {
	return (
		<span
			aria-hidden
			style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
			className={`leading-none ${className}`}
		>
			{filled ? "\uf005" : "\uf006"}
		</span>
	);
}

/**
 * Anchored popover for one launch picker's favorites: a top Save/Remove toggle
 * for the CURRENT combo, then the list of saved combos (apply on click, × to
 * remove). Portal-rendered (never clipped by a variant card), viewport-clamped,
 * left-aligned to the trigger; closes on click-outside. Escape is handled by the
 * overlay-layer stack (`useOverlayLayer`), which dismisses this menu before the
 * surrounding modal — the parent picker no longer stages it. Per-picker, so the
 * global favorites list is never duplicated across variant rows (decision 125).
 */
function FavoritesMenu({
	chips,
	activeAgentId,
	activeConfigId,
	activeEffort = null,
	activeAccount = null,
	accountName,
	currentIsFavorite,
	canSaveCurrent,
	onToggleCurrent,
	onApply,
	onRemove,
	onClose,
	anchorEl,
	triggerRef,
}: FavoritesMenuProps) {
	const t = useT();
	const reducedMotion = useReducedMotion();
	const [pos, setPos] = useState({ top: 0, left: 0 });
	const [visible, setVisible] = useState(false);
	const [entered, setEntered] = useState(false);
	const menuRef = useRef<HTMLDivElement>(null);
	// `anchorEl` IS the trigger, so it doubles as the fallback trigger ref.
	const anchorRef = useRef<HTMLElement | null>(anchorEl);
	anchorRef.current = anchorEl;

	useOverlayLayer(menuRef, { onDismiss: onClose, triggerRef: triggerRef ?? anchorRef, autoFocus: true });

	useLayoutEffect(() => {
		if (!menuRef.current) return;
		const anchor = anchorEl.getBoundingClientRect();
		const menu = menuRef.current.getBoundingClientRect();
		const vw = window.innerWidth;
		const vh = window.innerHeight;
		const pad = 8;

		let top = anchor.bottom + 4;
		// Left-align to the anchor: the trigger sits at the left of the picker row.
		let left = anchor.left;
		if (top + menu.height > vh - pad) top = anchor.top - menu.height - 4;
		if (left + menu.width > vw - pad) left = vw - menu.width - pad;
		if (left < pad) left = pad;
		if (top < pad) top = pad;

		setPos({ top, left });
		setVisible(true);
	}, [anchorEl, chips.length]);

	// The pre-measure frame is hidden by opacity, not `visibility` — a
	// visibility-hidden row cannot take the overlay layer's autofocus. Entering
	// one frame later gives the browser a 0-opacity paint to transition from.
	useEffect(() => {
		if (!visible) return;
		if (reducedMotion) {
			setEntered(true);
			return;
		}
		const id = requestAnimationFrame(() => setEntered(true));
		return () => cancelAnimationFrame(id);
	}, [reducedMotion, visible]);

	useEffect(() => {
		function handleClick(e: MouseEvent) {
			if (
				menuRef.current &&
				!menuRef.current.contains(e.target as Node) &&
				!anchorEl.contains(e.target as Node)
			) {
				onClose();
			}
		}
		document.addEventListener("mousedown", handleClick);
		return () => document.removeEventListener("mousedown", handleClick);
	}, [anchorEl, onClose]);

	const isCurrent = (chip: FavoriteChip) => chip.agentId === activeAgentId && chip.configId === activeConfigId && (chip.harnessThinkingLevel ?? null) === activeEffort;
	const namesAccount = chips.some((chip) => isCurrent(chip) && !!chip.account && chip.account === activeAccount);

	return createPortal(
		<div
			ref={menuRef}
			role="menu"
			aria-label={t("launch.favorites")}
			className={`fixed z-[10000] glass-float rounded-xl shadow-2xl shadow-black/40 border border-edge-active overflow-hidden py-1 max-w-[calc(100vw-1rem)] origin-top ${
				reducedMotion ? "" : "transition-[opacity,transform] duration-150"
			} ${entered ? "opacity-100 scale-100" : "opacity-0 scale-[0.98]"}`}
			style={{ top: pos.top, left: pos.left, width: 360 }}
			onClick={(e) => e.stopPropagation()}
		>
			{/* Save/Remove the CURRENT combo (mirrors the trigger star). Keeps the
			    menu open so the user sees the row appear/disappear in the list. */}
			<button
				type="button"
				role="menuitem"
				data-overlay-autofocus
				disabled={!canSaveCurrent}
				onClick={onToggleCurrent}
				title={currentIsFavorite ? t("launch.removeFavorite") : t("launch.addFavorite")}
				className={`w-full text-left px-3 py-1.5 flex items-center gap-2 text-xs outline-none transition-colors disabled:opacity-40 disabled:cursor-default ${
					currentIsFavorite ? "text-favorite hover:bg-overlay-hover" : "text-fg-2 hover:bg-overlay-hover hover:text-fg"
				}`}
			>
				<StarGlyph filled={currentIsFavorite} className="text-sm flex-shrink-0" />
				<span className="flex-1 truncate">
					{currentIsFavorite ? t("launch.removeFavorite") : t("launch.addFavorite")}
				</span>
			</button>

			{chips.length > 0 && <div className="my-1 border-t border-edge" />}

			{chips.map((chip) => {
				const isOn = isCurrent(chip) && (chip.account ? chip.account === activeAccount : !namesAccount);
				const account = chip.account ? (accountName?.(chip) ?? chip.account) : null;
				const effort = chip.harnessThinkingLevel ? t(effortLabelKey(chip.harnessThinkingLevel)) : null;
				const label = [chip.label, effort].filter(Boolean).join(" · ");
				return (
					<div
						key={`${chip.agentId} ${chip.storedConfigId} ${chip.harnessThinkingLevel ?? ""} ${chip.account ?? ""}`}
						className={`group flex items-center transition-colors ${isOn ? "bg-accent/15" : "hover:bg-overlay-hover"}`}
					>
						<button
							type="button"
							role="menuitemradio"
							aria-checked={isOn}
							onClick={() => onApply(chip)}
							className="flex-1 min-w-0 text-left pl-3 pr-2 py-1.5 flex items-center gap-2 outline-none focus:bg-overlay-hover"
							title={label}
							aria-label={[label, account].filter(Boolean).join(" · ")}
						>
							{/* The effort sits outside the truncated part, so a long label never hides High vs Low. */}
							<span className={`flex-1 min-w-0 flex items-center gap-1 text-xs ${isOn ? "text-accent" : "text-fg-2 group-hover:text-fg"}`}>
								<span className="truncate">{chip.label}</span>
								{effort && (
									<>
										<span aria-hidden="true" className="flex-shrink-0">·</span>
										<span className="flex-shrink-0">{effort}</span>
									</>
								)}
								{account && (
									<>
										<span aria-hidden="true" className="flex-shrink-0">·</span>
										<span className="max-w-[40%] flex-shrink-0 truncate streamer-private">{account}</span>
									</>
								)}
							</span>
							{isOn && (
								<svg className="w-3.5 h-3.5 flex-shrink-0 text-accent" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5}>
									<path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
								</svg>
							)}
						</button>
						<button
							type="button"
							aria-label={t("launch.removeFavorite")}
							title={t("launch.removeFavorite")}
							onClick={() => onRemove(chip)}
							className="flex-shrink-0 px-2 py-1.5 text-fg-muted hover:text-danger outline-none"
						>
							<svg
								aria-hidden
								className="w-3.5 h-3.5"
								fill="none"
								stroke="currentColor"
								viewBox="0 0 24 24"
							>
								<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M6 18L18 6M6 6l12 12" />
							</svg>
						</button>
					</div>
				);
			})}
		</div>,
		document.body,
	);
}

export default FavoritesMenu;
