import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { checkKindInput, KIND_ACCESS, KIND_WHEN_MAX, type KindField, type KindProblems, type KindSaved, type SubagentKindAccess, type SubagentKindChoice, type SubagentKindInput } from "../../shared/harness-subagent-kinds";
import { confirm } from "../confirm";
import Select from "../components/Select";
import { useEscapeClaim } from "../hooks/useEscapeClaim";
import { useT } from "../i18n";
import { handleRadioGroupKeys } from "../utils/radioGroupKeys";
import { useFocusTrap } from "../utils/useFocusTrap";
import { HarnessIcon } from "./HarnessIcon";
import { ROLE_BUTTON, ROLE_BUTTON_PRIMARY } from "./role-buttons";
import { ACCESS_DESCRIPTION, ACCESS_NAME, kindProblemText, kindRefusalText, useKindProjects } from "./subagent-kinds";
import { TOUCH_TARGET } from "./touch-target";
import { NEW_TASK_OWNER } from "../../shared/unsent-text";
import { forgetUnsentEdit, openUnsentEdit, useUnsentEdit } from "../unsent-edits";

const INPUT = "w-full min-w-0 rounded-lg border bg-raised px-2.5 py-1.5 text-sm text-fg outline-none transition-colors placeholder:text-fg-muted focus:border-accent/60 focus:ring-2 focus:ring-accent/20";
const EVERY = "";

export const NEW_KIND: SubagentKindInput = { name: "", when: "", access: "read", instructions: "", choice: null, projectId: null };

interface SubagentKindFormProps {
	title: string;
	start: SubagentKindInput;
	/** An existing one: Save, not Add. */
	existing?: boolean;
	renderModel: (field: { access: SubagentKindAccess; choice: SubagentKindChoice | null; onChange: (choice: SubagentKindChoice | null) => void; idPrefix: string }) => ReactNode;
	/** Null: it was settled elsewhere, and the form has nothing left to do. */
	onSubmit: (input: SubagentKindInput) => Promise<KindSaved | null>;
	onClose: () => void;
	/** The existing one's own actions, at the foot, over what the fields hold now. */
	actions?: (input: SubagentKindInput) => ReactNode;
}

/** Everything about one of the user's own subagents. Nothing is saved before its button, and typed text is never lost to a stray click. */
export function SubagentKindForm({ title, start, existing = false, renderModel, onSubmit, onClose: closeForm, actions }: SubagentKindFormProps) {
	const t = useT();
	const id = useId();
	const trapRef = useFocusTrap<HTMLDivElement>();
	const projects = useKindProjects();
	useEscapeClaim();
	const nameRef = useRef<HTMLInputElement>(null);
	const [edit] = useState(() => openUnsentEdit(NEW_TASK_OWNER, `subagent:${existing ? "edit" : "new"}:${encodeURIComponent(start.name)}`, start));
	const [input, setInput] = useState(edit.left ?? start);
	useUnsentEdit(edit, input, start);
	const onClose = () => {
		forgetUnsentEdit(edit);
		closeForm();
	};
	const [problems, setProblems] = useState<KindProblems>({});
	const [error, setError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	const [more, setMore] = useState(input.projectId !== null);
	const inFlight = useRef(false);
	useEffect(() => nameRef.current?.focus(), []);

	const set = (field: KindField | "projectId", change: Partial<SubagentKindInput>) => {
		setInput((current) => ({ ...current, ...change }));
		setProblems(({ [field as KindField]: _changed, ...rest }) => rest);
		setError(null);
	};
	const close = async () => {
		if (saving) return;
		const dirty = JSON.stringify(input) !== JSON.stringify(start);
		if (dirty && !(await confirm({ title: t("subagentKinds.discardTitle"), message: t("subagentKinds.discardMessage"), confirmLabel: t("subagentKinds.discardConfirm"), danger: true }))) return;
		onClose();
	};
	const show = (found: KindProblems) => {
		setProblems(found);
		const first = (["name", "when", "access", "choice", "instructions"] as const).find((field) => found[field]);
		if (first) document.getElementById(`${id}-${first}`)?.focus();
	};
	const submit = async () => {
		if (inFlight.current) return;
		const checked = checkKindInput(input);
		if (!checked.ok) return show(checked.problems);
		inFlight.current = true;
		setSaving(true);
		setError(null);
		try {
			const saved = await onSubmit(checked.input);
			if (!saved || saved.ok) return onClose();
			if (saved.reason === "problems") show(saved.problems);
			setError(kindRefusalText(t, saved));
		} catch (err) {
			setError(t("subagentKinds.saveFailed", { error: String((err as Error)?.message ?? err) }));
		} finally {
			inFlight.current = false;
			setSaving(false);
		}
	};

	const problem = (field: KindField) => problems[field] && (
		<p id={`${id}-${field}-problem`} role="alert" className="text-xs text-danger" data-testid={`subagent-kind-${field}-problem`}>{kindProblemText(t, field, problems[field], input.name.trim())}</p>
	);
	const described = (field: KindField, hint = false) => [hint && `${id}-${field}-hint`, problems[field] && `${id}-${field}-problem`].filter(Boolean).join(" ") || undefined;
	const edge = (field: KindField) => (problems[field] ? "border-danger" : "border-edge");
	const whenLength = input.when.trim().length;
	const ready = input.name.trim() !== "" && whenLength > 0;
	const projectOptions = [{ value: EVERY, label: t("subagentKinds.everyProject") }, ...projects.map((project) => ({ value: project.id, label: project.name })), ...(input.projectId && !projects.some((project) => project.id === input.projectId) ? [{ value: input.projectId, label: t("subagentKinds.thisProject") }] : [])];
	return createPortal(
		<div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/50 glass-scrim sm:p-4">
			<div
				ref={trapRef}
				role="dialog"
				aria-modal="true"
				aria-labelledby={`${id}-title`}
				tabIndex={-1}
				data-testid="subagent-kind-form"
				onKeyDown={(event) => {
					if (event.key !== "Escape" || event.defaultPrevented) return;
					event.stopPropagation();
					void close();
				}}
				className="glass-dialog flex max-h-full w-full flex-col overflow-hidden border-edge shadow-2xl outline-none max-sm:h-full sm:max-h-[calc(100dvh-2rem)] sm:max-w-[38rem] sm:rounded-2xl sm:border"
			>
				<form
					className="flex min-h-0 flex-1 flex-col"
					noValidate
					onSubmit={(event) => {
						event.preventDefault();
						void submit();
					}}
				>
					<div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 sm:px-6 sm:pt-6">
						<h2 id={`${id}-title`} className="break-words text-lg font-semibold text-fg">{title}</h2>
						<div className="space-y-1.5">
							<label htmlFor={`${id}-name`} className="block text-sm font-medium text-fg">{t("subagentKinds.name")}</label>
							<input id={`${id}-name`} ref={nameRef} value={input.name} onChange={(event) => set("name", { name: event.target.value })} placeholder={t("subagentKinds.namePlaceholder")} aria-invalid={!!problems.name} aria-describedby={described("name")} autoComplete="off" className={`${INPUT} ${TOUCH_TARGET} ${edge("name")}`} data-testid="subagent-kind-name" />
							{problem("name")}
						</div>
						<div className="space-y-1.5">
							<div className="flex items-baseline justify-between gap-2">
								<label htmlFor={`${id}-when`} className="text-sm font-medium text-fg">{t("subagentKinds.when")}</label>
								<span className={`text-xs tabular-nums ${whenLength > KIND_WHEN_MAX ? "text-danger" : "text-fg-3"}`} data-testid="subagent-kind-when-count">{t("subagentKinds.used", { used: String(whenLength), max: String(KIND_WHEN_MAX) })}</span>
							</div>
							<textarea id={`${id}-when`} rows={2} value={input.when} onChange={(event) => set("when", { when: event.target.value.replace(/\n/g, " ") })} placeholder={t("subagentKinds.whenPlaceholder")} aria-invalid={!!problems.when} aria-describedby={described("when", true)} className={`${INPUT} resize-none ${edge("when")}`} data-testid="subagent-kind-when" />
							<p id={`${id}-when-hint`} className="text-xs text-fg-3 text-pretty">{t("subagentKinds.whenHint")}</p>
							{problem("when")}
						</div>
						<div className="space-y-1.5">
							<p id={`${id}-access-label`} className="text-sm font-medium text-fg">{t("subagentKinds.access")}</p>
							<div role="radiogroup" id={`${id}-access`} aria-labelledby={`${id}-access-label`} aria-describedby={`${id}-access-hint`} className="divide-y divide-edge overflow-hidden rounded-xl border border-edge" onKeyDown={(event) => handleRadioGroupKeys(event, KIND_ACCESS, input.access, (access) => {
								set("access", { access });
								document.getElementById(`${id}-access-${access}`)?.focus();
							})}>
								{KIND_ACCESS.map((access) => {
									const on = input.access === access;
									return (
										<button key={access} id={`${id}-access-${access}`} type="button" role="radio" aria-checked={on} aria-labelledby={`${id}-access-${access}-name`} aria-describedby={`${id}-access-${access}-desc`} tabIndex={on ? 0 : -1} onClick={() => set("access", { access })} className={`flex w-full items-start gap-2.5 px-3 py-2 text-start transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${TOUCH_TARGET} ${on ? "bg-accent/10" : "hover:bg-fg/5"}`} data-testid={`subagent-kind-access-${access}`}>
											<span aria-hidden="true" className={`mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border ${on ? "border-accent" : "border-edge-active"}`}>{on && <span className="size-2 rounded-full bg-accent" />}</span>
											<span className="min-w-0">
												<span id={`${id}-access-${access}-name`} className="block text-sm font-medium text-fg">{t(ACCESS_NAME[access])}</span>
												<span id={`${id}-access-${access}-desc`} className="block text-xs text-fg-3 text-pretty">{t(ACCESS_DESCRIPTION[access])}</span>
											</span>
										</button>
									);
								})}
							</div>
							<p id={`${id}-access-hint`} className="text-xs text-fg-3">{t("subagentKinds.accessHint")}</p>
						</div>
						<div role="group" aria-labelledby={`${id}-choice-label`} className="space-y-1.5">
							<p id={`${id}-choice-label`} className="text-sm font-medium text-fg">{t("subagentKinds.model")}</p>
							{renderModel({ access: input.access, choice: input.choice, onChange: (choice) => set("choice", { choice }), idPrefix: `${id}-choice` })}
							{problem("choice")}
						</div>
						<div className="space-y-1.5">
							<label htmlFor={`${id}-instructions`} className="block text-sm font-medium text-fg">{t("subagentKinds.instructions")} <span className="font-normal text-fg-3">{t("subagentKinds.optional")}</span></label>
							<textarea id={`${id}-instructions`} rows={5} value={input.instructions} onChange={(event) => set("instructions", { instructions: event.target.value })} placeholder={t("subagentKinds.instructionsPlaceholder")} aria-invalid={!!problems.instructions} aria-describedby={described("instructions", true)} className={`${INPUT} resize-y leading-relaxed ${edge("instructions")}`} data-testid="subagent-kind-instructions" />
							<p id={`${id}-instructions-hint`} className="text-xs text-fg-3 text-pretty">{t("subagentKinds.instructionsHint")}</p>
							{problem("instructions")}
						</div>
						<div>
							<button type="button" aria-expanded={more} aria-controls={`${id}-more`} onClick={() => setMore(!more)} className={`-mx-1 inline-flex min-h-9 items-center gap-1.5 rounded-lg px-1 text-sm text-fg-2 hover:text-fg ${TOUCH_TARGET}`} data-testid="subagent-kind-more">
								<HarnessIcon name="chevron-right" className={`size-3.5 transition-transform ${more ? "rotate-90" : ""}`} />
								{t("subagentKinds.more")}
							</button>
							<div id={`${id}-more`} hidden={!more} className={more ? "mt-1 flex flex-wrap items-center gap-x-3 gap-y-1.5" : undefined}>
								<p id={`${id}-project-label`} className="min-w-0 flex-1 basis-32 text-sm font-medium text-fg">{t("subagentKinds.availableIn")}</p>
								<div className="min-w-0 flex-1 basis-56">
									<Select id={`${id}-project`} ariaLabel={t("subagentKinds.availableIn")} value={input.projectId ?? EVERY} options={projectOptions} onChange={(projectId) => set("projectId", { projectId: projectId || null })} searchable matchOn="label" growList triggerClassName={`min-h-9 ${TOUCH_TARGET}`} />
								</div>
							</div>
						</div>
					</div>
					<div className="shrink-0 border-t border-edge/60 p-4 sm:px-6">
						{error && <p role="alert" className="mb-3 text-sm text-danger text-pretty" data-testid="subagent-kind-error">{error}</p>}
						<div className="flex flex-wrap items-center gap-2">
							{actions?.(input)}
							<div className="ms-auto flex gap-2">
								<button type="button" disabled={saving} onClick={() => void close()} className={ROLE_BUTTON}>{t("subagentKinds.cancel")}</button>
								<button type="submit" disabled={saving || !ready} className={ROLE_BUTTON_PRIMARY} data-testid="subagent-kind-save">{t(existing ? "subagentKinds.save" : "subagentKinds.add")}</button>
							</div>
						</div>
					</div>
				</form>
			</div>
		</div>,
		document.body,
	);
}
