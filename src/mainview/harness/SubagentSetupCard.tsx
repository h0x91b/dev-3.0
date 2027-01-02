import { type ReactNode, useId, useRef, useState } from "react";
import { harnessProviderName } from "../../shared/harness-accounts";
import type { RouteProblem, SubagentAccountQuestion, SubagentRolePick, SubagentSetupAnswer, SubagentSetupItem, SubagentSetupProblem, UsableModel } from "../../shared/harness-subagent-roles";
import { TaskRefText } from "../components/TaskRefText";
import { harnessOwnerTaskId } from "../../shared/harness-chats";
import { useT } from "../i18n";
import { api } from "../rpc";
import { DecisionIcon, DOCKED_ACTIONS, DOCKED_CARD, DOCKED_EYEBROW, SUBAGENT_SETUP_DECISION } from "./DecisionDock";
import { modelKey } from "./model-routes";
import { ROLE_BUTTON } from "./role-buttons";
import { SETUP_CONTROL, SetupChoice } from "./SetupChoice";
import { SubagentAccountFacts, SubagentAccountSelect } from "./SubagentAccountSelect";
import { KeepModel, movable, SubagentMove, useKeepEffect } from "./SubagentMove";
import { ROLE_DESCRIPTION, ROLE_NAME, RouteProblemText, useSubagentRoles } from "./subagent-roles";
import { SubagentRolePicker, suggestedPick } from "./SubagentRolePicker";
import { TOUCH_TARGET } from "./touch-target";
import { useDev3Launch } from "./use-dev3-launch";

const ITEM = "flex min-w-0 flex-col gap-2 border-t border-edge pt-3 first:border-t-0 first:pt-0";

/**
 * Subagents that cannot start until the user decides: which model looks at images when the chat's cannot, one choice
 * however many wait on it, or which account may run them when Auto has none left. Cancel ends the wait of that item's subagents and nothing else. A
 * replacement for a failed subagent is asked for here too. It, and a move to another model at a limit, is saved only when told to.
 */
export function SubagentSetupCard({ projectId, taskId, items }: { projectId: string; taskId: string; items: SubagentSetupItem[] }) {
	const t = useT();
	const id = useId();
	const { settings } = useSubagentRoles({ projectId, taskId });
	const launch = useDev3Launch(true, { configId: null });
	const providers = settings && settings !== "failed" ? settings.providers : undefined;
	const [picks, setPicks] = useState<Record<string, SubagentRolePick | null>>({});
	const [problems, setProblems] = useState<Record<string, SubagentSetupProblem>>({});
	/** What each box said, and of which model, when it was ticked: it counts for that alone. */
	const [kept, setKept] = useState<Record<string, string | null>>({});
	const [onlyChat, setOnlyChat] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [sending, setSending] = useState(false);
	const inFlight = useRef(false);
	const roles = items.filter((item) => !item.account);
	const saves = roles.some((item) => !item.replaces);
	// Another job may have joined that needs more of the model than the one picked.
	const offered = ({ key, images }: SubagentSetupItem) => {
		const pick = picks[key];
		return !images || !pick || images.usable.some(({ model }) => modelKey(model) === modelKey(pick.model));
	};
	const pickOf = (item: SubagentSetupItem) => (item.key in picks && offered(item) ? picks[item.key] : (item.images ? firstUsable(item.images.usable) : item.replaces?.current ?? suggestedPick(item.role, launch)));
	const saidOf = (item: SubagentSetupItem) => {
		const pick = pickOf(item);
		return item.keeps && pick ? JSON.stringify([item.keeps, modelKey(pick.model)]) : null;
	};
	const keeps = (item: SubagentSetupItem) => !!kept[item.key] && kept[item.key] === saidOf(item);
	const clearProblem = (key: string) => setProblems(({ [key]: _changed, ...rest }) => rest);
	const choose = (key: string, pick: SubagentRolePick | null) => {
		setPicks((current) => ({ ...current, [key]: pick }));
		clearProblem(key);
	};
	const ready = settings !== null && roles.every(pickOf);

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
	const start = () => void send(roles.map((item) => ({ key: item.key, pick: pickOf(item) as SubagentRolePick, ...(item.keeps && keeps(item) ? { keep: item.keeps.scope } : {}) })));
	const jobs = (item: SubagentSetupItem) => (
		<p className="break-words text-xs text-fg-2" data-testid="subagent-setup-jobs"><TaskRefText text={t.plural("subagentRoles.waiting", item.jobs.length, { jobs: item.jobs.map((job) => job.label).join(", ") })} contextProjectId={projectId} taskId={harnessOwnerTaskId(taskId)} pathLinks={false} /></p>
	);
	const cancel = (item: SubagentSetupItem) => (
		<button type="button" disabled={sending} onClick={() => void send([{ key: item.key }])} aria-describedby={`${id}-${item.key}`} className={`${ROLE_BUTTON} shrink-0`} data-testid="subagent-setup-cancel">
			{t.plural("subagentRoles.cancelJobs", item.jobs.length)}
		</button>
	);
	const move = (item: SubagentSetupItem) => {
		if (!item.moves) return null;
		const entries = movable(launch.entries, item.moves);
		return entries.length > 0 && <SubagentMove item={item} moves={item.moves} entries={entries} launch={launch} providers={settings && settings !== "failed" ? settings.providers : null} busy={sending} main={!item.account?.options.length} onChange={() => clearProblem(item.key)} onMove={(answer) => void send([{ key: item.key, ...answer }])} />;
	};
	const problem = (item: SubagentSetupItem) => problems[item.key] && (
		<p role="alert" className="text-xs text-danger text-pretty" data-testid="subagent-setup-problem">
			<RouteProblemText problem={problems[item.key]} />{problems[item.key].keeping && ` ${t("subagentRoles.keepBlocked")}`}
		</p>
	);

	return (
		<section className={`dev3-ui card ${DOCKED_CARD}`} aria-label={t("subagentRoles.title")} data-testid="subagent-setup">
			<p className={`flex items-center gap-1.5 ${DOCKED_EYEBROW}`}>
				<DecisionIcon decisionKey={SUBAGENT_SETUP_DECISION} />
				{t("subagentRoles.title")}
			</p>
			<ul className="mt-1 flex flex-col gap-4">
				{items.map((item) => item.account && (
					<li key={item.key} className={ITEM} aria-labelledby={`${id}-${item.key}`} data-testid="subagent-setup-item" data-key={item.key}>
						<AccountQuestion id={`${id}-${item.key}`} question={item.account} busy={sending} count={item.jobs.length} jobs={jobs(item)} move={move(item)} onCancel={() => void send([{ key: item.key }])} onPick={(accountId, once) => void send([{ key: item.key, accountId, ...(once ? { once } : {}) }])} />
						{problem(item)}
					</li>
				))}
				{roles.length > 0 && (
					<li className={ITEM}>
						<h4 className="text-sm font-semibold text-fg">{t(saves ? "subagentRoles.imagesHeading" : "subagentRoles.replaceHeading")}</h4>
						<ul className="flex flex-col gap-4">
							{roles.map((item) => (
								<li key={item.key} className={ITEM} aria-labelledby={`${id}-${item.key}`} data-testid="subagent-setup-item" data-key={item.key}>
									<div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
										<div className="min-w-0 flex-1 basis-56">
											<h5 id={`${id}-${item.key}`} className="text-sm font-semibold text-fg">{item.own?.name ?? t(item.role === "reviewer" ? "subagentRoles.builtInReviewer" : ROLE_NAME[item.role])}</h5>
											<p className="text-xs text-fg-2 text-pretty" data-testid="subagent-setup-why">{item.images ? t("subagentRoles.imagesWhy", { model: item.images.model }) : t(ROLE_DESCRIPTION[item.role])}</p>
											{jobs(item)}
										</div>
										<SubagentRolePicker
											launch={launch}
											role={item.role}
											idPrefix={`${id}-${item.key}`}
											value={pickOf(item)}
											providers={providers}
											onChange={(pick) => choose(item.key, pick)}
											usable={item.images?.usable}
										/>
										{cancel(item)}
									</div>
									{item.replaces && <>
										<ReplaceReason item={item} problem={item.replaces.problem} kept={keeps(item)} />
										{item.keeps && <KeepModel keeps={item.keeps} checked={keeps(item)} disabled={sending} onChange={(keep) => setKept((current) => ({ ...current, [item.key]: keep ? saidOf(item) : null }))} />}
									</>}
									{problem(item)}
								</li>
							))}
						</ul>
					</li>
				)}
			</ul>
			{error && <p role="alert" className="mt-2 text-xs text-danger">{error}</p>}
			{roles.length > 0 && (
				<div className={`mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 ${DOCKED_ACTIONS}`}>
					<button type="button" disabled={sending || !ready} onClick={start} className={`primary ${SETUP_CONTROL}`} data-testid="subagent-setup-start">
						{t.plural("subagentRoles.start", roles.reduce((count, item) => count + item.jobs.length, 0))}
					</button>
					{saves && (
						<label className={`flex cursor-pointer items-center gap-2 text-sm text-fg ${TOUCH_TARGET}`}>
							<input type="checkbox" checked={onlyChat} disabled={sending} onChange={(event) => setOnlyChat(event.target.checked)} aria-describedby={`${id}-scope`} data-testid="subagent-setup-only-chat" />
							{t("subagentRoles.onlyChat")}
						</label>
					)}
					{saves && <p id={`${id}-scope`} className="basis-full text-xs text-fg-3 text-pretty">{t(onlyChat ? "subagentRoles.scopeChat" : "subagentRoles.scopeShared")}</p>}
				</div>
			)}
		</section>
	);
}

const firstUsable = ([first]: readonly UsableModel[]): (SubagentRolePick & { modelLabel: string }) | null => first ? { model: first.model, modelLabel: first.name, thinkingLevel: null } : null;

/** Why a failed subagent's own route cannot go on, and how long the pick for its replacement counts. */
function ReplaceReason({ item, problem, kept }: { item: SubagentSetupItem; problem: RouteProblem; kept: boolean }) {
	const t = useT();
	const effect = useKeepEffect(item.keeps, kept);
	return (
		<p className="text-xs text-warning-strong text-pretty" data-testid="subagent-setup-reason">
			<RouteProblemText problem={problem} /> {effect ?? t("subagentRoles.replaceOnce")}
		</p>
	);
}

/** Subagents no account may run by itself now: what they wait for, and who may do it instead, for this start or from now on. */
function AccountQuestion({ id, question, busy, count, jobs, move, onCancel, onPick }: { id: string; question: SubagentAccountQuestion; busy: boolean; count: number; jobs: ReactNode; move?: ReactNode; onCancel: () => void; onPick: (accountId: string, once: boolean) => void }) {
	const t = useT();
	const { provider, why, options, waits } = question;
	const [picked, setPicked] = useState<string | null>(null);
	const option = options.find((each) => each.accountId === picked) ?? options[0];
	const providerName = harnessProviderName(provider);
	const byKey = option?.payment === "api";
	// Nothing to wait for: the choice itself comes first, the reason after it.
	const asks = !waits && why.code !== "key";
	// A key offered for a model the call named, or beside a spent subscription, is for this start alone.
	const lasts = !byKey || (why.code === "key" && !why.named);
	const cancel = <SetupChoice disabled={busy} onClick={onCancel} aria-describedby={id} label={t.plural("subagentRoles.cancelJobs", count)} effect={t("subagentRoles.cancelEffect")} data-testid="subagent-setup-cancel" />;
	return (
		<>
			<h4 id={id} className="text-sm font-semibold text-fg text-balance" data-testid="subagent-account-why">{asks ? t.plural("subagentRoles.askWhich", count, { provider: providerName }) : why.code === "key" ? t(why.moved ? "subagentRoles.askLeftKey" : why.session ? "subagentRoles.askSessionKey" : "subagentRoles.askKey", { provider: providerName }) : <RouteProblemText problem={why} />}</h4>
			<p className="text-xs text-fg-2 text-pretty">{t.plural("subagentRoles.askIntro", count)} {asks && <RouteProblemText problem={why} />}{waits && t.plural(option ? "subagentRoles.askWaitsOrChoose" : "subagentRoles.askWaits", count)}</p>
			{jobs}
			{option && (
				<div className="flex min-w-0 flex-col gap-1">
					<p className="text-xs font-semibold text-fg">{t("subagentRoles.accountPays")}</p>
					{options.length > 1
						? <div className="flex min-w-0"><SubagentAccountSelect id={`${id}-select`} ariaLabel={t("subagentRoles.accountPays")} provider={provider} options={options} value={option.accountId} onChange={setPicked} /></div>
						: <SubagentAccountFacts provider={provider} option={option} />}
					<p id={`${id}-note`} className="text-xs text-fg-2 text-pretty">{t(byKey ? "subagentRoles.noteKey" : "subagentRoles.noteSubscription", { provider: providerName })}</p>
				</div>
			)}
			{(option || !move) && <div className={option ? "mt-1 grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,14rem),1fr))]" : "mt-1 flex"}>
				{option && <>
					{/* No main button where the answer costs money. */}
					{byKey && <SetupChoice disabled={busy} onClick={() => onPick(option.accountId, true)} aria-describedby={`${id}-note`} label={t("subagentRoles.onceKey")} effect={t("subagentRoles.onceKeyEffect")} data-testid="subagent-account-once" />}
					{/* A subscription serves the whole chat, so there is no "just this once". */}
					{lasts && <SetupChoice primary={!byKey} disabled={busy} onClick={() => onPick(option.accountId, false)} aria-describedby={`${id}-note`} label={t(byKey ? "subagentRoles.useKey" : "subagentRoles.useInChat")} effect={t(!byKey ? "subagentRoles.useInChatEffect" : "session" in why ? "subagentRoles.useSessionEffect" : "subagentRoles.useEffect", { provider: providerName })} data-testid="subagent-account-use" />}
				</>}
				{!move && cancel}
			</div>}
			{move && <>
				{move}
				<div className="flex border-t border-edge pt-3">{cancel}</div>
			</>}
		</>
	);
}
