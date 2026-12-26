import {
	useState,
	useEffect,
	useRef,
	useLayoutEffect,
} from "react";
import { createPortal } from "react-dom";
import { useEscapeKey } from "../hooks/useEscapeKey";
import { useIsControlHidden } from "../hooks/useIsControlHidden";
import type { Label, Project } from "../../shared/types";
import { useT } from "../i18n";
import { useLiftOverDialog } from "../utils/useLiftOverDialog";

interface LabelPickerProps {
	project: Project;
	/** Creates a label on `project`; reports its own failure and rejects. */
	onCreateLabel: (name: string) => Promise<Label>;
	onClose: () => void;
	anchorEl: HTMLElement;
	/** Currently-selected label ids (controlled by the parent). */
	selectedIds: string[];
	/** Toggle a label on/off. The parent owns persistence (local state for a
	 *  not-yet-created task, or an RPC for an existing one). */
	onToggle: (labelId: string) => void;
}

function fuzzyMatch(text: string, query: string): boolean {
	if (!query) return true;
	const lower = text.toLowerCase();
	const q = query.toLowerCase();
	let qi = 0;
	for (let i = 0; i < lower.length && qi < q.length; i++) {
		if (lower[i] === q[qi]) qi++;
	}
	return qi === q.length;
}

interface LabelPickerPanelProps {
	project: Project;
	onCreateLabel: (name: string) => Promise<Label>;
	selectedIds: string[];
	onToggle: (labelId: string) => void;
	/** Focus the search field on mount. */
	autoFocus?: boolean;
}

/** Search, toggle and create rows, without a surface: the popover and the task menu flyout both host it. */
export function LabelPickerPanel({ project, onCreateLabel, selectedIds, onToggle, autoFocus = true }: LabelPickerPanelProps) {
	const t = useT();
	const [query, setQuery] = useState("");
	const [saving, setSaving] = useState(false);
	const inputRef = useRef<HTMLInputElement>(null);

	// The "label-creation" control (§5.10) hides only creation; applying an existing label stays.
	const labelCreationHidden = useIsControlHidden("label-creation");
	const labels = project.labels ?? [];

	const filtered = query
		? labels.filter((l) => fuzzyMatch(l.name, query))
		: labels;

	const showCreate =
		!labelCreationHidden &&
		query.trim().length > 0 &&
		!labels.some((l) => l.name.toLowerCase() === query.trim().toLowerCase());

	useEffect(() => {
		if (autoFocus) inputRef.current?.focus();
	}, [autoFocus]);

	function toggleLabel(label: Label) {
		onToggle(label.id);
	}

	async function createAndAssign() {
		const name = query.trim();
		if (!name || saving) return;
		setSaving(true);
		try {
			const label = await onCreateLabel(name);
			// Select it via the controlled toggle — the parent owns persistence.
			onToggle(label.id);
			setQuery("");
		} catch {
			// onCreateLabel already told the user.
		}
		setSaving(false);
	}

	async function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
		if (e.key === "Enter") {
			e.preventDefault();
			if (filtered.length > 0 && !showCreate) {
				await toggleLabel(filtered[0]);
			} else if (showCreate) {
				await createAndAssign();
			}
		}
	}

	return (
		<>
			{/* Search input */}
			<div className="p-2 border-b border-edge/50">
				<input
					ref={inputRef}
					type="text"
					value={query}
					onChange={(e) => setQuery(e.target.value)}
					onKeyDown={handleKeyDown}
					placeholder={t("labels.searchPlaceholder")}
					className="w-full bg-elevated border border-edge rounded-lg px-2.5 py-1.5 text-xs text-fg placeholder-fg-muted outline-none focus:border-accent/50 transition-colors"
					disabled={saving}
				/>
			</div>

			{/* Label list */}
			<div className="max-h-48 overflow-y-auto py-1">
				{filtered.length === 0 && !showCreate && (
					<div className="px-3 py-4 text-xs text-fg-muted text-center">
						{t("labels.noLabels")}
					</div>
				)}
				{filtered.map((label) => {
					const isOn = selectedIds.includes(label.id);
					return (
						<button
							key={label.id}
							type="button"
							onClick={() => toggleLabel(label)}
							disabled={saving}
							className="w-full text-left px-3 py-2 flex items-center gap-2.5 hover:bg-overlay-hover transition-colors"
						>
							{/* Color dot */}
							<span
								className="w-3 h-3 rounded-full flex-shrink-0"
								style={{ background: label.color }}
							/>
							<span className="text-xs text-fg flex-1 truncate">{label.name}</span>
							{/* Checkmark */}
							{isOn && (
								<svg
									className="w-3.5 h-3.5 flex-shrink-0"
									viewBox="0 0 24 24"
									fill="none"
									stroke="currentColor"
									strokeWidth={2.5}
									style={{ color: label.color }}
								>
									<path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
								</svg>
							)}
						</button>
					);
				})}

				{/* Create new label */}
				{showCreate && (
					<button
						type="button"
						onClick={createAndAssign}
						disabled={saving}
						className="w-full text-left px-3 py-2 flex items-center gap-2.5 hover:bg-overlay-hover transition-colors border-t border-edge/40"
					>
						<svg
							className="w-3.5 h-3.5 flex-shrink-0 text-accent"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth={2.5}
						>
							<path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
						</svg>
						<span className="text-xs text-accent truncate">
							{t("labels.createLabel", { name: query.trim() })}
						</span>
					</button>
				)}
			</div>
		</>
	);
}

function LabelPicker({ project, onCreateLabel, onClose, anchorEl, selectedIds, onToggle }: LabelPickerProps) {
	const [pos, setPos] = useState({ top: 0, left: 0 });
	const [visible, setVisible] = useState(false);
	const pickerRef = useRef<HTMLDivElement>(null);

	// Position the picker relative to anchor, clamped to viewport
	useLayoutEffect(() => {
		if (!pickerRef.current) return;
		const anchor = anchorEl.getBoundingClientRect();
		const picker = pickerRef.current.getBoundingClientRect();
		const vw = window.innerWidth;
		const vh = window.innerHeight;
		const pad = 8;

		let top = anchor.bottom + 4;
		let left = anchor.left;

		if (top + picker.height > vh - pad) {
			top = anchor.top - picker.height - 4;
		}
		if (left + picker.width > vw - pad) {
			left = vw - picker.width - pad;
		}
		if (left < pad) left = pad;
		if (top < pad) top = pad;

		setPos({ top, left });
		setVisible(true);
	}, [anchorEl]);

	useEscapeKey(onClose);
	useLiftOverDialog(pickerRef, () => anchorEl);
	// Close on click outside
	useEffect(() => {
		function handleClick(e: MouseEvent) {
			if (
				pickerRef.current &&
				!pickerRef.current.contains(e.target as Node) &&
				!anchorEl.contains(e.target as Node)
			) {
				onClose();
			}
		}
		document.addEventListener("mousedown", handleClick);
		return () => {
			document.removeEventListener("mousedown", handleClick);
		};
	}, [anchorEl, onClose]);

	return createPortal(
		<div
			ref={pickerRef}
			data-menu-surface
			className="fixed z-50 glass-float rounded-xl shadow-2xl shadow-black/40 border border-edge-active overflow-hidden"
			style={{
				top: pos.top,
				left: pos.left,
				width: 220,
				visibility: visible ? "visible" : "hidden",
			}}
			onClick={(e) => e.stopPropagation()}
		>
			<LabelPickerPanel
				project={project}
				onCreateLabel={onCreateLabel}
				selectedIds={selectedIds}
				onToggle={onToggle}
			/>
		</div>,
		document.body,
	);
}

export default LabelPicker;
