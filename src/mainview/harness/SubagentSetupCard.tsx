import { useId, useRef, useState } from "react";
import type { RouteProblem, SubagentRolePick, SubagentSetupAnswer, SubagentSetupItem } from "../../shared/harness-subagent-roles";
import { TaskRefText } from "../components/TaskRefText";
import { harnessOwnerTaskId } from "../../shared/harness-chats";
import { useT } from "../i18n";
import { api } from "../rpc";
import { DecisionIcon, DOCKED_ACTIONS, DOCKED_CARD, DOCKED_EYEBROW, SUBAGENT_SETUP_DECISION } from "./DecisionDock";
import { ROLE_BUTTON } from "./role-buttons";
import { ROLE_DESCRIPTION, ROLE_NAME, RouteProblemText } from "./subagent-roles";
import { SubagentRolePicker } from "./SubagentRolePicker";
import { TOUCH_TARGET } from "./touch-target";

const CONTROL = `min-h-9 text-sm ${TOUCH_TARGET}`;

/**
 * Subagents that cannot start until the user says who does their role: one choice per role, however many wait on it.
 * Cancel ends the wait of that role's subagents and nothing else. A replacement for a failed subagent is asked for
 * here too, and is never saved.
 */
export function SubagentSetupCard({ projectId, taskId, items }: { projectId: string; taskId: string; items: SubagentSetupItem[] }) {
	const t = useT();
	const id = useId();
	const [picks, setPicks] = useState<Record<string, SubagentRolePick | null>>({});
	const [problems, setProblems] = useState<Record<string, RouteProblem>>({});
	const [onlyChat, setOnlyChat] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [sending, setSending] = useState(false);
	const inFlight = useRef(false);
	const saves = items.some((item) => !item.replaces);
	const ready = items.every((item) => picks[item.key]);

	const send = async (answers: SubagentSetupAnswer[]) => {
		if (inFlight.current) return;
		inFlight.current = true;
		setSending(true);
		setError(null);
		try {
			const result = await api.request.answerHarnessSubagentSetup({ projectId, taskId, answers, scope: onlyChat ? "chat" : "shared" });
			setProblems(result.problems);
		} catch (err) {
			setError(t("harness.sendFailed", { error: String((err as Error)?.message ?? err) }));
		} finally {
			inFlight.current = false;
			setSending(false);
		}
	};

	return (
		<section className={`dev3-ui card ${DOCKED_CARD}`} aria-labelledby={`${id}-title`} data-testid="subagent-setup">
			<p className={`flex items-center gap-1.5 ${DOCKED_EYEBROW}`}>
				<DecisionIcon decisionKey={SUBAGENT_SETUP_DECISION} />
				{t("subagentRoles.title")}
			</p>
			<h4 id={`${id}-title`} className="mt-1 text-sm font-semibold text-fg">{t(saves ? "subagentRoles.setupHeading" : "subagentRoles.replaceHeading")}</h4>
			<ul className="mt-2 flex flex-col gap-4">
				{items.map((item) => (
					<li key={item.key} className="flex min-w-0 flex-col gap-2 border-t border-edge pt-3 first:border-t-0 first:pt-0" aria-labelledby={`${id}-${item.key}`} data-testid="subagent-setup-item" data-key={item.key}>
						<div className="flex min-w-0 items-start gap-3">
							<div className="min-w-0 flex-1">
								<h5 id={`${id}-${item.key}`} className="text-sm font-semibold text-fg">{t(ROLE_NAME[item.role])}</h5>
								<p className="text-xs text-fg-2 text-pretty">{t(ROLE_DESCRIPTION[item.role])}</p>
								<p className="mt-1 break-words text-xs text-fg-2" data-testid="subagent-setup-jobs"><TaskRefText text={t.plural("subagentRoles.waiting", item.jobs.length, { jobs: item.jobs.map((job) => job.label).join(", ") })} contextProjectId={projectId} taskId={harnessOwnerTaskId(taskId)} pathLinks={false} /></p>
							</div>
							<button type="button" disabled={sending} onClick={() => void send([{ key: item.key, pick: null }])} aria-describedby={`${id}-${item.key}`} className={`${ROLE_BUTTON} shrink-0`} data-testid="subagent-setup-cancel">
								{t.plural("subagentRoles.cancelJobs", item.jobs.length)}
							</button>
						</div>
						{item.replaces && (
							<p className="text-xs text-warning-strong text-pretty" data-testid="subagent-setup-reason">
								<RouteProblemText problem={item.replaces.problem} /> {t("subagentRoles.replaceOnce")}
							</p>
						)}
						<SubagentRolePicker
							role={item.role}
							startsNow
							idPrefix={`${id}-${item.key}`}
							value={item.replaces?.current ?? null}
							busy={sending}
							onChange={(pick) => {
								setPicks((current) => ({ ...current, [item.key]: pick }));
								setProblems(({ [item.key]: _changed, ...rest }) => rest);
							}}
						/>
						{problems[item.key] && (
							<p role="alert" className="text-xs text-danger text-pretty" data-testid="subagent-setup-problem">
								<RouteProblemText problem={problems[item.key]} />
							</p>
						)}
					</li>
				))}
			</ul>
			{error && <p role="alert" className="mt-2 text-xs text-danger">{error}</p>}
			<div className={`mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 ${DOCKED_ACTIONS}`}>
				<button type="button" disabled={sending || !ready} onClick={() => void send(items.map((item) => ({ key: item.key, pick: picks[item.key] })))} className={`primary ${CONTROL}`} data-testid="subagent-setup-start">
					{t.plural("subagentRoles.start", items.reduce((count, item) => count + item.jobs.length, 0))}
				</button>
				{saves && (
					<label className={`flex cursor-pointer items-center gap-2 text-sm text-fg ${TOUCH_TARGET}`}>
						<input type="checkbox" checked={onlyChat} disabled={sending} onChange={(event) => setOnlyChat(event.target.checked)} aria-describedby={`${id}-scope`} data-testid="subagent-setup-only-chat" />
						{t("subagentRoles.onlyChat")}
					</label>
				)}
				{saves && <p id={`${id}-scope`} className="basis-full text-xs text-fg-3 text-pretty">{t(onlyChat ? "subagentRoles.scopeChat" : "subagentRoles.scopeShared")}</p>}
			</div>
		</section>
	);
}
