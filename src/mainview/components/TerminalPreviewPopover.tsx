import { attentionText } from "../attention-text";
import { useCallback, useEffect, useRef, useState } from "react";
import { TaskRefText } from "./TaskRefText";
import { toast } from "../toast";
import { createPortal } from "react-dom";
import type { TerminalPreviewState } from "../hooks/useTerminalPreview";
import { api } from "../rpc";
import { useT } from "../i18n";
import type { CodingAgent, Task } from "../../shared/types";
import { describeTaskAgentAccounts } from "../utils/taskAgentAccounts";
import { TaskAgentAccountsList } from "./TaskAgentAccounts";
import { forgetUnsentEdit, openUnsentEdit, type UnsentEdit, useUnsentEdit } from "../unsent-edits";

const OVERVIEW_MAX_LEN = 500;
const FALLBACK_DESCRIPTION_CHARS = 240;
const EDIT_ICON = "\u{F040}"; // nf-mdi-pencil
const SAVE_ICON = "\u{F00C}"; // nf-fa-check
const CANCEL_ICON = "\u{F00D}"; // nf-fa-times
const REVERT_ICON = "\u{F0450}"; // nf-md-undo_variant

interface TerminalPreviewPopoverProps extends TerminalPreviewState {
	/** Full task id (resolved by consumer from activeTaskId). */
	taskId?: string | null;
	projectId?: string | null;
	/** Agent-written overview (read-only for UI display/edit purposes). */
	overview?: string | null;
	/** User-edited override. When present, takes precedence over `overview`. */
	userOverview?: string | null;
	description?: string | null;
	/** Accumulated attention reasons from `dev3 attention` — shown as a banner atop the popover. */
	attentionReasons?: string[];
	/** With `agents`, adds the per-agent account block. */
	task?: Task | null;
	agents?: CodingAgent[];
}

function truncate(text: string, maxLen: number): string {
	const clean = text.replace(/\s+/g, " ").trim();
	if (clean.length <= maxLen) return clean;
	return clean.slice(0, maxLen - 1) + "…";
}

function TerminalPreviewPopover({
	open,
	html,
	loading,
	pos,
	cancelClose,
	scheduleClose,
	taskId,
	projectId,
	overview,
	userOverview,
	description,
	attentionReasons,
	task,
	agents,
}: TerminalPreviewPopoverProps) {
	const t = useT();
	const reasons = (attentionReasons ?? []).map((r) => attentionText(t, r.trim())).filter(Boolean);
	const hasReason = reasons.length > 0;
	const [editing, setEditing] = useState(false);
	const [value, setValue] = useState("");
	const [saving, setSaving] = useState(false);
	const wrapperRef = useRef<HTMLDivElement | null>(null);
	const textareaRef = useRef<HTMLTextAreaElement | null>(null);

	// Reset editor whenever the popover switches to a different task or closes.
	useEffect(() => {
		setEditing(false);
		setValue("");
		setSaving(false);
	}, [taskId, open]);

	// The effective overview shown everywhere: the user edit wins if present.
	const aiOverview = overview?.trim() || "";
	const userEdit = userOverview?.trim() || "";
	const effectiveOverview = userEdit || aiOverview;
	const hasUserOverride = userEdit.length > 0;

	const [edit, setEdit] = useState<UnsentEdit<string> | null>(null);
	useUnsentEdit(editing ? edit : null, value, effectiveOverview);
	/** Saved or cancelled: nothing of this edit comes back. */
	const stopEditing = useCallback(() => {
		forgetUnsentEdit(edit);
		setEditing(false);
	}, [edit]);

	const startEditing = useCallback(() => {
		if (!taskId || !projectId) return;
		const next = openUnsentEdit(taskId, "overview", effectiveOverview);
		setEdit(next);
		// Prefill with whatever is currently shown — user edit if present,
		// otherwise the AI version so the user can tweak instead of starting blank.
		setValue(next.left ?? effectiveOverview);
		setEditing(true);
		cancelClose();
		// Keep popover anchored while the textarea is focused.
		setTimeout(() => textareaRef.current?.focus(), 0);
	}, [taskId, projectId, effectiveOverview, cancelClose]);

	const cancelEditing = useCallback(() => {
		stopEditing();
		setValue("");
	}, [stopEditing]);

	const save = useCallback(async () => {
		if (!taskId || !projectId) return;
		const trimmed = value.trim();
		if (trimmed.length > OVERVIEW_MAX_LEN) return;
		// Saving the same text that's already shown — no-op.
		if (trimmed === effectiveOverview) {
			stopEditing();
			return;
		}
		setSaving(true);
		try {
			if (!trimmed || trimmed === aiOverview) {
				// Empty save or user typed exactly the AI version — drop the
				// override so the agent's overview is shown again.
				await api.request.clearUserOverview({ taskId, projectId });
			} else {
				await api.request.setUserOverview({
					taskId,
					projectId,
					userOverview: trimmed,
				});
			}
			stopEditing();
		} catch (err) {
			toast.error(t("overview.saveFailed", { error: String(err) }), { taskId: taskId ?? undefined });
		}
		setSaving(false);
	}, [taskId, projectId, value, effectiveOverview, aiOverview, stopEditing, t]);

	const revertToAI = useCallback(async () => {
		if (!taskId || !projectId) return;
		setSaving(true);
		try {
			await api.request.clearUserOverview({ taskId, projectId });
			stopEditing();
			setValue("");
		} catch (err) {
			toast.error(t("overview.saveFailed", { error: String(err) }), { taskId: taskId ?? undefined });
		}
		setSaving(false);
	}, [taskId, projectId, stopEditing, t]);

	if (!open) return null;

	const hasOverview = effectiveOverview.length > 0;
	const hasDescription = !!(description && description.trim());
	const canEdit = !!taskId && !!projectId;
	const showOverviewBlock = hasOverview || hasDescription || editing;
	const showAgentsBlock = !!task && (task.terminalBackend === "native" || describeTaskAgentAccounts(task, agents ?? [], null).length > 0);

	const overBudget = value.length > OVERVIEW_MAX_LEN;

	const displayText = hasOverview
		? effectiveOverview
		: hasDescription
			? truncate(description!, FALLBACK_DESCRIPTION_CHARS)
			: "";

	const labelKey = hasOverview ? "overview.label" : "overview.labelFallback";

	return createPortal(
		<div
			ref={wrapperRef}
			className="fixed z-50 rounded-xl shadow-2xl shadow-black/50 border border-edge-active overflow-hidden transition-opacity duration-150 glass-float flex flex-col"
			style={{
				top: pos.top,
				left: pos.left,
				width: 420,
				maxHeight: editing ? 520 : 420,
				opacity: html || loading || showOverviewBlock || showAgentsBlock || hasReason ? 1 : 0,
			}}
			onMouseEnter={cancelClose}
			onMouseLeave={() => { if (!editing) scheduleClose(); }}
			onClick={(e) => e.stopPropagation()}
		>
			{hasReason && (
				<div className="flex items-start gap-2 border-b border-danger/30 bg-danger/10 px-2.5 py-2">
					<span
						className="text-danger text-sm leading-none mt-0.5 flex-shrink-0"
						style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
					>
						{"\u{F009A}"}
					</span>
					<div className="min-w-0 flex-1">
						<div className="text-nano font-semibold uppercase tracking-wider text-danger/80">
							{reasons.length > 1 ? `${t("task.attentionLabel")} (${reasons.length})` : t("task.attentionLabel")}
						</div>
						<div className="flex flex-col gap-0.5 mt-0.5">
							{reasons.map((reason, i) => (
								<div key={i} className="text-xs text-fg leading-snug break-words flex gap-1.5">
									{reasons.length > 1 && <span className="text-danger/60 flex-shrink-0">{i + 1}.</span>}
									<span className="min-w-0"><TaskRefText text={reason} contextProjectId={projectId ?? undefined} taskId={taskId ?? undefined} pathLinks={false} /></span>
								</div>
							))}
						</div>
					</div>
				</div>
			)}
			{showOverviewBlock && (
				<div className="flex flex-col border-b border-edge p-2 gap-1">
					<div className="flex items-center justify-between gap-2">
						<div className="flex items-center gap-1.5 min-w-0">
							<span
								className={`text-nano font-semibold uppercase tracking-wider ${
									hasOverview ? "text-fg-3" : "text-fg-muted"
								}`}
							>
								{t(labelKey)}
							</span>
							{hasUserOverride && (
								<span
									className="text-nano text-fg-muted italic"
									title={t("overview.editedByYouHint")}
								>
									{t("overview.editedByYou")}
								</span>
							)}
						</div>
						<div className="flex items-center gap-2">
							{canEdit && !editing && hasUserOverride && (
								<button
									type="button"
									onClick={() => void revertToAI()}
									disabled={saving}
									className="flex-shrink-0 text-fg-muted hover:text-accent transition-colors leading-none disabled:opacity-40"
									title={t("overview.revertToAI")}
									aria-label={t("overview.revertToAI")}
								>
									<span style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'", fontSize: "0.875rem" }}>
										{REVERT_ICON}
									</span>
								</button>
							)}
							{canEdit && !editing && (
								<button
									type="button"
									onClick={startEditing}
									className="flex-shrink-0 text-fg-muted hover:text-fg-2 transition-colors leading-none"
									title={t("overview.edit")}
									aria-label={t("overview.edit")}
								>
									<span style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'", fontSize: "0.875rem" }}>
										{EDIT_ICON}
									</span>
								</button>
							)}
						</div>
					</div>
					{editing ? (
						<>
							<textarea
								ref={textareaRef}
								value={value}
								onChange={(e) => setValue(e.target.value)}
								onFocus={cancelClose}
								onKeyDown={(e) => {
									if (e.key === "Escape") {
										e.preventDefault();
										e.stopPropagation();
										cancelEditing();
									} else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
										e.preventDefault();
										void save();
									}
								}}
								rows={5}
								disabled={saving}
								placeholder={t("overview.editPlaceholder")}
								className="w-full resize-none bg-base border border-edge-active rounded px-2 py-1.5 text-xs leading-snug text-fg focus:border-accent"
							/>
							<div className="flex items-center justify-between gap-2">
								<span
									className={`text-nano font-mono ${
										overBudget ? "text-danger" : "text-fg-muted"
									}`}
								>
									{value.length}/{OVERVIEW_MAX_LEN}
								</span>
								<div className="flex items-center gap-2">
									<span className="text-nano text-fg-muted">
										{t("overview.saveHint")}
									</span>
									<button
										type="button"
										onClick={cancelEditing}
										disabled={saving}
										className="flex-shrink-0 text-fg-muted hover:text-danger transition-colors leading-none"
										title={t("overview.cancel")}
										aria-label={t("overview.cancel")}
									>
										<span style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'", fontSize: "0.875rem" }}>
											{CANCEL_ICON}
										</span>
									</button>
									<button
										type="button"
										onClick={() => void save()}
										disabled={saving || overBudget || !value.trim() && !hasOverview}
										className="flex-shrink-0 text-fg-muted hover:text-accent transition-colors leading-none disabled:opacity-40 disabled:hover:text-fg-muted"
										title={t("overview.save")}
										aria-label={t("overview.save")}
									>
										<span style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'", fontSize: "0.875rem" }}>
											{SAVE_ICON}
										</span>
									</button>
								</div>
							</div>
						</>
					) : (
						<p
							className={`text-xs leading-snug whitespace-pre-wrap break-words ${
								hasOverview ? "text-fg-2" : "text-fg-3 italic"
							}`}
							style={{
								display: "-webkit-box",
								WebkitLineClamp: 6,
								WebkitBoxOrient: "vertical",
								overflow: "hidden",
							}}
						>
							{displayText ? <TaskRefText text={displayText} contextProjectId={projectId ?? undefined} taskId={taskId ?? undefined} /> : t("overview.empty")}
						</p>
					)}
				</div>
			)}
			{showAgentsBlock && (
				<TaskAgentAccountsList
					task={task!}
					agents={agents ?? []}
					frame={(list) => (
						<div className={`flex flex-col gap-1 p-2${html || loading ? " border-b border-edge" : ""}`}>
							<span className="text-nano font-semibold uppercase tracking-wider text-fg-3">{t("taskAgents.title")}</span>
							{list}
						</div>
					)}
				/>
			)}

			<div className="flex-1 min-h-0 overflow-hidden">
				{loading ? (
					<div className="flex items-center justify-center h-20">
						<div className="w-4 h-4 border-2 border-fg-muted/30 border-t-fg-muted rounded-full animate-spin" />
					</div>
				) : html ? (
					<pre
						className="overflow-hidden m-0 p-2"
						style={{
							fontFamily: "monospace",
							fontSize: "5px",
							lineHeight: "6px",
							color: "#d3d7cf",
							whiteSpace: "pre",
							userSelect: "none",
						}}
						dangerouslySetInnerHTML={{ __html: html }}
					/>
				) : null}
			</div>
		</div>,
		document.body,
	);
}

export default TerminalPreviewPopover;
