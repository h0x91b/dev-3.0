import { useEffect, useId, useRef, useState } from "react";
import { useT } from "../i18n";
import Tooltip from "./Tooltip";

export interface SidebarViewOption {
	id: string;
	label: string;
	detail: string;
	checked: boolean;
	disabled?: boolean;
	onToggle: () => void;
}

interface SidebarViewMenuProps {
	options: SidebarViewOption[];
	/** Set when a task left out of the list needs the user: names it and draws the red dot. */
	attention?: string;
}

/**
 * How the Active Tasks list is shown, behind one labelled button in the filter
 * row. The panel hangs from the row, which must be `relative`: anchored to the
 * button it would leave a 240px sidebar on the left.
 */
export default function SidebarViewMenu({ options, attention }: SidebarViewMenuProps) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const containerRef = useRef<HTMLDivElement>(null);
	const buttonRef = useRef<HTMLButtonElement>(null);
	const panelId = useId();
	const active = open || options.some((option) => option.checked);

	useEffect(() => {
		if (!open) return;
		function onPointerDown(e: MouseEvent) {
			if (!containerRef.current?.contains(e.target as Node)) setOpen(false);
		}
		function onKeyDown(e: KeyboardEvent) {
			if (e.key !== "Escape") return;
			e.stopPropagation();
			setOpen(false);
			buttonRef.current?.focus();
		}
		window.addEventListener("mousedown", onPointerDown);
		window.addEventListener("keydown", onKeyDown);
		return () => {
			window.removeEventListener("mousedown", onPointerDown);
			window.removeEventListener("keydown", onKeyDown);
		};
	}, [open]);

	return (
		<div ref={containerRef} className="flex-shrink-0">
			<Tooltip content={t("sidebar.view")} detail={attention ?? t("ttip.sidebar.view")} placement="bottom">
				<button
					ref={buttonRef}
					type="button"
					onClick={() => setOpen(!open)}
					aria-label={attention ? `${t("sidebar.view")} — ${attention}` : t("sidebar.view")}
					aria-expanded={open}
					aria-controls={open ? panelId : undefined}
					className={`relative flex h-6 items-center rounded-lg border px-1.5 text-dense font-medium transition-colors ${
						active ? "border-accent/50 bg-accent/10 text-accent" : "border-edge text-fg-3 hover:bg-elevated hover:text-fg"
					}`}
					data-testid="sidebar-view-button"
					data-help-id="sidebar.view"
				>
					{t("sidebar.view")}
					{attention && (
						<span
							className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-danger"
							aria-hidden="true"
							data-testid="sidebar-hidden-attention-dot"
						/>
					)}
				</button>
			</Tooltip>
			{open && (
				<div
					id={panelId}
					role="group"
					aria-label={t("sidebar.view")}
					className="absolute right-3 top-full z-50 w-56 max-w-[calc(100%-1.5rem)] rounded-lg border border-edge py-1 glass-float shadow-lg"
					data-testid="sidebar-view-menu"
				>
					{options.map((option) => (
						<button
							key={option.id}
							type="button"
							role="checkbox"
							aria-checked={option.checked}
							aria-label={option.label}
							aria-describedby={`${panelId}-${option.id}`}
							disabled={option.disabled}
							onClick={option.onToggle}
							className="flex w-full items-start gap-2 px-3 py-1.5 text-left text-sm text-fg-2 transition-colors enabled:hover:bg-overlay-hover enabled:hover:text-fg disabled:opacity-50"
							data-testid={`sidebar-view-${option.id}`}
						>
							<span
								aria-hidden
								className={`mt-0.5 flex h-3.5 w-3.5 flex-shrink-0 items-center justify-center rounded border transition-colors ${
									option.checked ? "border-accent bg-accent-fill text-white" : "border-edge-active"
								}`}
							>
								{option.checked && (
									<svg className="h-2.5 w-2.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3}>
										<path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
									</svg>
								)}
							</span>
							<span className="min-w-0">
								<span className="block">{option.label}</span>
								<span id={`${panelId}-${option.id}`} className="block text-dense text-fg-3">{option.detail}</span>
							</span>
						</button>
					))}
				</div>
			)}
		</div>
	);
}
