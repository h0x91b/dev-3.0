import { type ComponentProps, Fragment, type ReactNode, useId, useRef, useState } from "react";
import type { SubagentKindInput, SubagentKindProposal } from "../../shared/harness-subagent-kinds";
import { useT } from "../i18n";
import { api } from "../rpc";
import { DecisionIcon, DOCKED_ACTIONS, DOCKED_CARD, DOCKED_EYEBROW, SUBAGENT_SETUP_DECISION } from "./DecisionDock";
import { SubagentKindForm } from "./SubagentKindForm";
import { ACCESS_NAME, kindProblemText, kindRefusalText, sameAsRole } from "./subagent-kinds";
import { TOUCH_TARGET } from "./touch-target";

const CONTROL = `min-h-9 text-sm ${TOUCH_TARGET}`;

/** A subagent the agent wrote. The host saves what this card shows: the click names only its id. */
export function SubagentKindProposalCard({ projectId, taskId, proposal, projects, renderModel }: { projectId: string; taskId: string; proposal: SubagentKindProposal } & Pick<ComponentProps<typeof SubagentKindForm>, "projects" | "renderModel">) {
	const t = useT();
	const id = useId();
	const [editing, setEditing] = useState(false);
	const [sending, setSending] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const inFlight = useRef(false);
	const { name, when, access, instructions, projectId: only } = proposal.input;
	const reply = (answer: { kind: "add" } | { kind: "drop" } | { kind: "edited"; input: SubagentKindInput }) => api.request.answerHarnessSubagentKindProposal({ projectId, taskId, proposalId: proposal.id, answer });

	const answer = async (kind: "add" | "drop") => {
		if (inFlight.current) return;
		inFlight.current = true;
		setSending(true);
		setError(null);
		try {
			const result = await reply({ kind });
			if (!result) setError(t("subagentKinds.proposalGone"));
			else if (!result.ok) setError(result.reason === "problems" ? Object.entries(result.problems).map(([field, code]) => kindProblemText(t, field as never, code, name)).join(" ") : kindRefusalText(t, result));
		} catch (err) {
			setError(t("subagentKinds.saveFailed", { error: String((err as Error)?.message ?? err) }));
		} finally {
			inFlight.current = false;
			setSending(false);
		}
	};

	const facts: [string, ReactNode][] = [
		[t("subagentKinds.when"), when],
		[t("subagentKinds.access"), t(ACCESS_NAME[access])],
		[t("subagentKinds.model"), sameAsRole(t, access)],
		[t("subagentKinds.availableIn"), t(only ? "subagentKinds.thisProject" : "subagentKinds.everyProject")],
	];
	return (
		<section className={`dev3-ui card ${DOCKED_CARD}`} aria-labelledby={`${id}-title`} aria-describedby={`${id}-note`} data-testid="subagent-kind-proposal">
			<p className={`flex items-center gap-1.5 ${DOCKED_EYEBROW}`}>
				<DecisionIcon decisionKey={SUBAGENT_SETUP_DECISION} />
				{t("subagentRoles.title")}
			</p>
			<h4 id={`${id}-title`} className="mt-1 break-words text-sm font-semibold text-fg">{t("subagentKinds.proposalTitle", { name })}</h4>
			<p id={`${id}-note`} className="text-xs text-fg-3 text-pretty">{t("subagentKinds.proposalNote")}</p>
			<dl className="mt-3 grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
				{facts.map(([label, value]) => (
					<Fragment key={label}>
						<dt className="text-fg-3">{label}</dt>
						<dd className="min-w-0 break-words text-fg">{value}</dd>
					</Fragment>
				))}
			</dl>
			<h5 className="mt-3 text-xs text-fg-3">{t("subagentKinds.instructions")}</h5>
			<p className="mt-1 whitespace-pre-wrap break-words rounded-lg border border-edge bg-base px-3 py-2 text-xs leading-relaxed text-fg-2" data-testid="subagent-kind-proposal-instructions">{instructions || t("subagentKinds.noInstructions")}</p>
			{error && <p role="alert" className="mt-2 text-xs text-danger text-pretty">{error}</p>}
			<div className={`mt-2 flex flex-wrap items-center gap-2 ${DOCKED_ACTIONS}`}>
				<button type="button" disabled={sending} onClick={() => void answer("add")} className={`primary ${CONTROL}`} data-testid="subagent-kind-proposal-add">{t("subagentKinds.add")}</button>
				<button type="button" disabled={sending} onClick={() => setEditing(true)} className={CONTROL} data-testid="subagent-kind-proposal-edit">{t("subagentKinds.editFirst")}</button>
				<button type="button" disabled={sending} onClick={() => void answer("drop")} className={CONTROL} data-testid="subagent-kind-proposal-drop">{t("subagentKinds.drop")}</button>
			</div>
			{editing && (
				<SubagentKindForm
					title={t("subagentKinds.newTitle")}
					start={proposal.input}
					projects={projects}
					renderModel={renderModel}
					onClose={() => setEditing(false)}
					onSubmit={async (input) => {
						const result = await reply({ kind: "edited", input });
						return result?.ok && result.kind === null ? null : (result as Exclude<typeof result, { kind: null }>);
					}}
				/>
			)}
		</section>
	);
}
