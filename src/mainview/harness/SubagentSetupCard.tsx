import { type ReactNode, useId, useRef, useState } from "react";
import { harnessProviderName, providerFamily } from "../../shared/harness-accounts";
import type { RouteProblem, SubagentAccountQuestion, SubagentProvider, SubagentRolePick, SubagentSetupAnswer, SubagentSetupItem } from "../../shared/harness-subagent-roles";
import { TaskRefText } from "../components/TaskRefText";
import { harnessOwnerTaskId } from "../../shared/harness-chats";
import { useT } from "../i18n";
import { api } from "../rpc";
import { DecisionIcon, DOCKED_ACTIONS, DOCKED_CARD, DOCKED_EYEBROW, SUBAGENT_SETUP_DECISION } from "./DecisionDock";
import { StoredAccountName } from "./HarnessAccountName";
import { ACCOUNT_SLOT, withAccount } from "./HarnessRoutes";
import { ROLE_BUTTON } from "./role-buttons";
import { SubagentAccountName, SubagentAccountSelect } from "./SubagentAccountSelect";
import { ROLE_DESCRIPTION, ROLE_NAME, RouteProblemText, useSubagentRoles } from "./subagent-roles";
import { SubagentRolePicker, suggestedPick } from "./SubagentRolePicker";
import { TOUCH_TARGET } from "./touch-target";
import { useDev3Launch } from "./use-dev3-launch";

const CONTROL = `min-h-9 text-sm ${TOUCH_TARGET}`;
const ITEM = "flex min-w-0 flex-col gap-2 border-t border-edge pt-3 first:border-t-0 first:pt-0";

/** What ends by itself, and the wait with it. */
const PASSES: ReadonlySet<string> = new Set(["limit", "refused", "signed-out"]);

const NO_PROVIDERS: SubagentProvider[] = [];

/** A provider whose account is still to choose, for one of the picked models. */
const openProvider = (providers: readonly SubagentProvider[], pick: SubagentRolePick | null | undefined) =>
	pick ? providers.find((each) => each.chosen === null && each.provider === providerFamily(pick.model.provider)) : undefined;

/**
 * Subagents that cannot start until the user decides: what does their role, one choice per role however many wait on
 * it, or which account of a provider runs them. Cancel ends the wait of that item's subagents and nothing else. A
 * replacement for a failed subagent is asked for here too, and is never saved.
 */
export function SubagentSetupCard({ projectId, taskId, items }: { projectId: string; taskId: string; items: SubagentSetupItem[] }) {
	const t = useT();
	const id = useId();
	const { settings } = useSubagentRoles({ projectId, taskId });
	const launch = useDev3Launch(true, { configId: null });
	const providers = settings && settings !== "failed" ? settings.providers : NO_PROVIDERS;
	const [picks, setPicks] = useState<Record<string, SubagentRolePick | null>>({});
	const [accounts, setAccounts] = useState<Record<string, string>>({});
	const [problems, setProblems] = useState<Record<string, RouteProblem>>({});
	const [onlyChat, setOnlyChat] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [sending, setSending] = useState(false);
	const inFlight = useRef(false);
	const roles = items.filter((item) => !item.account);
	const saves = roles.some((item) => !item.replaces);
	const pickOf = (item: SubagentSetupItem) => (item.key in picks ? picks[item.key] : (item.replaces?.current ?? suggestedPick(item.role, launch)));
	const open = [...new Set(roles.flatMap((item) => openProvider(providers, pickOf(item)) ?? []))];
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
	const start = () => void send(roles.map((item) => {
		const pick = pickOf(item) as SubagentRolePick;
		const provider = openProvider(providers, pick);
		return { key: item.key, pick, ...(provider ? { accountId: accounts[provider.provider] ?? provider.suggested } : {}) };
	}));
	const jobs = (item: SubagentSetupItem) => (
		<p className="break-words text-xs text-fg-2" data-testid="subagent-setup-jobs"><TaskRefText text={t.plural("subagentRoles.waiting", item.jobs.length, { jobs: item.jobs.map((job) => job.label).join(", ") })} contextProjectId={projectId} taskId={harnessOwnerTaskId(taskId)} pathLinks={false} /></p>
	);
	const cancel = (item: SubagentSetupItem) => (
		<button type="button" disabled={sending} onClick={() => void send([{ key: item.key }])} aria-describedby={`${id}-${item.key}`} className={`${ROLE_BUTTON} shrink-0`} data-testid="subagent-setup-cancel">
			{t.plural("subagentRoles.cancelJobs", item.jobs.length)}
		</button>
	);
	const problem = (item: SubagentSetupItem) => problems[item.key] && (
		<p role="alert" className="text-xs text-danger text-pretty" data-testid="subagent-setup-problem">
			<RouteProblemText problem={problems[item.key]} />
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
						<AccountQuestion id={`${id}-${item.key}`} question={item.account} busy={sending} jobs={jobs(item)} cancel={cancel(item)} onPick={(accountId, once) => void send([{ key: item.key, accountId, ...(once ? { once } : {}) }])} />
						{problem(item)}
					</li>
				))}
				{roles.length > 0 && (
					<li className={ITEM}>
						<h4 className="text-sm font-semibold text-fg">{t(saves ? "subagentRoles.setupHeading" : "subagentRoles.replaceHeading")}</h4>
						<ul className="flex flex-col gap-4">
							{roles.map((item) => (
								<li key={item.key} className={ITEM} aria-labelledby={`${id}-${item.key}`} data-testid="subagent-setup-item" data-key={item.key}>
									<div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
										<div className="min-w-0 flex-1 basis-56">
											<h5 id={`${id}-${item.key}`} className="text-sm font-semibold text-fg">{item.own?.name ?? t(ROLE_NAME[item.role])}</h5>
											<p className="text-xs text-fg-2 text-pretty">{t(ROLE_DESCRIPTION[item.role])}</p>
											{jobs(item)}
										</div>
										<SubagentRolePicker
											launch={launch}
											role={item.role}
											idPrefix={`${id}-${item.key}`}
											value={pickOf(item)}
											providers={providers}
											onChange={(pick) => {
												setPicks((current) => ({ ...current, [item.key]: pick }));
												setProblems(({ [item.key]: _changed, ...rest }) => rest);
											}}
										/>
										{cancel(item)}
									</div>
									{item.replaces && (
										<p className="text-xs text-warning-strong text-pretty" data-testid="subagent-setup-reason">
											<RouteProblemText problem={item.replaces.problem} /> {t("subagentRoles.replaceOnce")}
										</p>
									)}
									{problem(item)}
								</li>
							))}
							{open.map(({ provider, options, suggested }) => (
								<li key={provider} className={ITEM} data-testid="subagent-setup-account">
									<div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
										<div className="min-w-0 flex-1 basis-56">
											<h5 className="text-sm font-semibold text-fg">{t("subagentRoles.accountOf", { provider: harnessProviderName(provider) })}</h5>
											<p className="text-xs text-fg-2 text-pretty">{t("subagentRoles.accountOnce", { provider: harnessProviderName(provider) })}</p>
										</div>
										<SubagentAccountSelect
											id={`${id}-account-${provider}`}
											ariaLabel={t("subagentRoles.accountOf", { provider: harnessProviderName(provider) })}
											provider={provider}
											options={options}
											value={accounts[provider] ?? suggested}
											onChange={(accountId) => setAccounts((current) => ({ ...current, [provider]: accountId }))}
										/>
									</div>
								</li>
							))}
						</ul>
					</li>
				)}
			</ul>
			{error && <p role="alert" className="mt-2 text-xs text-danger">{error}</p>}
			{roles.length > 0 && (
				<div className={`mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 ${DOCKED_ACTIONS}`}>
					<button type="button" disabled={sending || !ready} onClick={start} className={`primary ${CONTROL}`} data-testid="subagent-setup-start">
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

/** Subagents whose provider's account is missing or cannot work now: one button moves them, for good or for this start. */
function AccountQuestion({ id, question, busy, jobs, cancel, onPick }: { id: string; question: SubagentAccountQuestion; busy: boolean; jobs: ReactNode; cancel: ReactNode; onPick: (accountId: string, once: boolean) => void }) {
	const t = useT();
	const { provider, why, options, suggested } = question;
	const [picked, setPicked] = useState(suggested);
	const option = options.find((each) => each.accountId === picked) ?? options[0];
	const providerName = harnessProviderName(provider);
	const byKey = option.payment === "api";
	const title = why.code === "choose" || why.code === "differs" ? t("subagentRoles.askChoose", { provider: providerName })
		: why.code === "key" ? t("subagentRoles.askKey", { provider: providerName }) : <RouteProblemText problem={why} />;
	return (
		<>
			<h4 id={id} className="text-sm font-semibold text-fg text-balance" data-testid="subagent-account-why">{title}</h4>
			{why.code === "differs" && <p className="text-xs text-fg-2 text-pretty">{withAccount(t("subagentRoles.askDiffers", { account: ACCOUNT_SLOT }), <StoredAccountName accountId={why.accountId} stored={why.account} provider={why.provider} />)}</p>}
			{jobs}
			{options.length > 1 && <SubagentAccountSelect id={`${id}-select`} ariaLabel={t("subagentRoles.accountOf", { provider: providerName })} provider={provider} options={options} value={option.accountId} onChange={setPicked} />}
			<div className="flex flex-wrap items-center gap-2">
				{/* No main button where the answer costs money. */}
				<button type="button" disabled={busy} onClick={() => onPick(option.accountId, false)} className={byKey ? ROLE_BUTTON : `primary ${CONTROL}`} aria-describedby={`${id}-note`} data-testid="subagent-account-use">
					{/* One flex item: as several, the spaces around the account's name are lost. */}
					<span>{withAccount(t(byKey ? "subagentRoles.useKey" : "subagentRoles.useAccount", { account: ACCOUNT_SLOT }), <SubagentAccountName provider={provider} option={option} />)}</span>
				</button>
				<button type="button" disabled={busy} onClick={() => onPick(option.accountId, true)} className={ROLE_BUTTON} aria-describedby={`${id}-note`} data-testid="subagent-account-once">{t("subagentRoles.justOnce")}</button>
				{cancel}
			</div>
			<p id={`${id}-note`} className="text-xs text-fg-3 text-pretty">{t(byKey ? "subagentRoles.noteKey" : "subagentRoles.noteSubscription", { provider: providerName })}{PASSES.has(why.code) && ` ${t("subagentRoles.noteRecheck")}`}</p>
		</>
	);
}
