import type { ReactNode } from "react";
import { UNSOLICITED_DIALOG_QUIET_MS, useDialogKeyboardGuard } from "../utils/dialog-keyboard-guard";
import { useFocusTrap } from "../utils/useFocusTrap";

/**
 * Chrome shared by the checklist dialogs that answer several tasks at once: an agent's
 * bulk request (`AgentBatchRequestModal`) and the merged-branch list (`MergeCompletionBatchModal`).
 */

export type BatchDialogTone = "danger" | "accent" | "neutral";

const FRAME_TONE: Record<BatchDialogTone, string> = {
	danger: "border-danger ring-2 ring-danger/30",
	accent: "border-accent/40",
	neutral: "border-edge",
};

/** The modal chrome. Its focus trap and keyboard guard exist only while it is on screen, never behind the aside bar. */
export function BatchDialogFrame({ tone, labelledBy, describedBy, testId, attrs, onEscape, onActivity, children }: {
	tone: BatchDialogTone;
	labelledBy: string;
	describedBy: string;
	testId: string;
	attrs?: Record<`data-${string}`, string>;
	onEscape: () => void;
	onActivity?: () => void;
	children: ReactNode;
}) {
	const trapRef = useFocusTrap<HTMLDivElement>();
	useDialogKeyboardGuard(trapRef, { quietMs: UNSOLICITED_DIALOG_QUIET_MS, onEscape, onKeyActivity: onActivity });
	return (
		<div
			className="fixed inset-0 z-[90] flex items-center justify-center bg-black/50 glass-scrim"
			onMouseDown={(e) => { if (e.target === e.currentTarget) e.preventDefault(); }}
			onPointerDownCapture={onActivity}
		>
			<div
				ref={trapRef}
				role="dialog"
				aria-modal="true"
				aria-labelledby={labelledBy}
				aria-describedby={describedBy}
				tabIndex={-1}
				data-testid={testId}
				data-confirm-panel
				{...attrs}
				className={`glass-dialog rounded-2xl shadow-2xl border w-[34rem] max-w-[calc(100vw-2rem)] max-h-[calc(100vh-2rem)] flex flex-col overflow-hidden outline-none ${FRAME_TONE[tone]}`}
			>
				{children}
			</div>
		</div>
	);
}

/** The bar a checklist steps aside into while the user reads a task it lists. */
export function BatchAsideBar({ label, regionLabel, resumeLabel, dot, testId, resumeTestId, onResume }: {
	label: string;
	regionLabel: string;
	resumeLabel: string;
	dot: "danger" | "accent" | "success";
	testId: string;
	resumeTestId: string;
	onResume: () => void;
}) {
	const dotClass = dot === "danger" ? "bg-danger" : dot === "success" ? "bg-success" : "bg-accent";
	return (
		<div
			className="fixed inset-x-0 bottom-4 z-[90] mx-auto flex w-fit max-w-[calc(100vw-2rem)] items-center gap-3 rounded-xl glass-float py-2 pl-4 pr-2 shadow-2xl"
			role="region"
			aria-label={regionLabel}
			data-testid={testId}
		>
			<span className={`h-2 w-2 shrink-0 rounded-full ${dotClass}`} aria-hidden />
			<span className="min-w-0 truncate text-sm text-fg">{label}</span>
			<button
				type="button"
				onClick={onResume}
				className="shrink-0 rounded-lg bg-accent-fill px-3 py-1.5 text-sm text-white transition-[background-color,transform] duration-150 hover:bg-accent-fill-hover active:scale-[0.96]"
				data-testid={resumeTestId}
			>
				{resumeLabel}
			</button>
		</div>
	);
}

/** The chevron that unfolds a checklist row to its task's details. */
export function BatchRowExpandButton({ expanded, controls, label, testId, onToggle }: {
	expanded: boolean;
	controls: string;
	label: string;
	testId: string;
	onToggle: () => void;
}) {
	return (
		<button
			type="button"
			onClick={onToggle}
			aria-expanded={expanded}
			aria-controls={expanded ? controls : undefined}
			aria-label={label}
			title={label}
			className="m-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-fg-3 transition-[color,background-color,transform] duration-150 hover:bg-overlay-hover hover:text-fg motion-safe:active:scale-[0.96] focus-visible:outline focus-visible:outline-1 focus-visible:outline-accent"
			data-testid={testId}
		>
			<span
				aria-hidden
				className={`text-sm leading-none transition-transform duration-150 ${expanded ? "rotate-90" : ""}`}
				style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
			>
				{"\u{F0142}"}
			</span>
		</button>
	);
}
