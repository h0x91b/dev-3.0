import { type ReactNode, useCallback, useEffect, useState } from "react";
import type { NamedAccount } from "../../shared/harness-account-label";
import { harnessProviderName } from "../../shared/harness-accounts";
import type { HarnessSubagentRole, RouteProblem, SubagentRoleChoice, SubagentRoleSettings, SubagentSetupItem } from "../../shared/harness-subagent-roles";
import { isAutoChoice } from "../../shared/harness-subagent-roles";
import { type TFunction, type TranslationKey, useLocale, useT } from "../i18n";
import { api } from "../rpc";
import { effortLabelKey } from "./effort-labels";
import HarnessAccountName, { StoredAccountName } from "./HarnessAccountName";
import { ACCOUNT_SLOT, withAccount } from "./HarnessRoutes";
import { accountOrdinal } from "./model-routes";

/** The chat whose own choices are read; null reads only the ones every chat shares. */
export type ChatIds = { projectId: string; taskId: string } | null;

export const ROLE_NAME: Record<HarnessSubagentRole, TranslationKey> = { worker: "subagentRoles.worker", scout: "subagentRoles.scout", vision: "subagentRoles.vision" };
export const ROLE_DESCRIPTION: Record<HarnessSubagentRole, TranslationKey> = { worker: "subagentRoles.workerDesc", scout: "subagentRoles.scoutDesc", vision: "subagentRoles.visionDesc" };

const ROLES_EVENT = "rpc:harnessSubagentRolesChanged";
const SETUP_EVENT = "rpc:harnessSubagentSetupChanged";

/** The saved choices, kept current; null until read, "failed" when the read failed. */
export function useSubagentRoles(ids: ChatIds) {
	const [settings, setSettings] = useState<SubagentRoleSettings | "failed" | null>(null);
	const { projectId, taskId } = ids ?? {};
	const load = useCallback(() => {
		let live = true;
		Promise.resolve()
			.then(() => api.request.getHarnessSubagentRoles(projectId && taskId ? { projectId, taskId } : {}))
			.then((next) => live && setSettings(next), () => live && setSettings("failed"));
		return () => {
			live = false;
		};
	}, [projectId, taskId]);
	useEffect(() => {
		let stop = load();
		const onChange = (event: Event) => {
			const { taskId: changed } = (event as CustomEvent<{ taskId: string | null }>).detail;
			if (changed !== null && changed !== taskId) return;
			stop();
			stop = load();
		};
		window.addEventListener(ROLES_EVENT, onChange);
		return () => {
			stop();
			window.removeEventListener(ROLES_EVENT, onChange);
		};
	}, [load, taskId]);
	return { settings, setSettings, reload: load };
}

/** The subagents of this chat that wait for the user to say who does their work. */
export function useSubagentSetup(projectId: string, taskId: string): SubagentSetupItem[] {
	const [items, setItems] = useState<SubagentSetupItem[]>([]);
	useEffect(() => {
		let live = true;
		// A push that arrives while the first read is on its way is the newer word.
		let pushed = false;
		setItems([]);
		Promise.resolve()
			.then(() => api.request.getHarnessSubagentSetup({ projectId, taskId }))
			.then((next) => live && !pushed && setItems(next ?? []), () => {});
		const onChange = (event: Event) => {
			const detail = (event as CustomEvent<{ taskId: string; items: SubagentSetupItem[] }>).detail;
			if (detail.taskId !== taskId) return;
			pushed = true;
			setItems(detail.items);
		};
		window.addEventListener(SETUP_EVENT, onChange);
		return () => {
			live = false;
			window.removeEventListener(SETUP_EVENT, onChange);
		};
	}, [projectId, taskId]);
	return items;
}

/** Why a choice cannot do the work, in the user's words, with the account named by its sign-in. */
export function RouteProblemText({ problem }: { problem: RouteProblem }) {
	const t = useT();
	const [locale] = useLocale();
	return <>{routeProblemText(t, locale, problem)}</>;
}

function routeProblemText(t: TFunction, locale: string, problem: RouteProblem): ReactNode {
	const account = ACCOUNT_SLOT;
	// Signed out of the model's provider, it goes by what it still has.
	const named = (text: string) => ("account" in problem ? withAccount(text, <StoredAccountName accountId={problem.accountId} stored={problem.account} provider={problem.code === "signed-out" ? null : problem.provider} />) : text);
	switch (problem.code) {
		case "removed": return t("subagentRoles.problemRemoved");
		case "failed": return t("subagentRoles.problemFailed");
		case "signed-out": return named(t("subagentRoles.problemSignedOut", { account, provider: harnessProviderName(problem.provider) }));
		case "refused": return named(t("subagentRoles.problemRefused", { account }));
		case "model": return named(t("subagentRoles.problemModel", { account, model: problem.model }));
		case "api-key": return named(t("subagentRoles.problemApiKey", { account, model: problem.model }));
		case "effort": return named(t("subagentRoles.problemEffort", { account, model: problem.model, effort: t(effortLabelKey(problem.effort)) }));
		case "images": return t("subagentRoles.problemImages", { model: problem.model });
		case "auto-none": return t("subagentRoles.problemAutoNone", { model: problem.model });
		case "auto-no-data": return t("subagentRoles.problemAutoNoData", { model: problem.model });
		case "auto-limits": {
			if (!problem.resetsAt) return t("subagentRoles.problemAutoLimits", { model: problem.model });
			const time = new Date(problem.resetsAt).toLocaleString(locale, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
			return t("subagentRoles.problemAutoLimitsUntil", { model: problem.model, time });
		}
	}
}

/** Model, effort and account of a choice, on one line; two accounts of one name are told apart by number. */
export function RoleChoiceSummary({ choice, accounts }: { choice: SubagentRoleChoice; accounts: readonly (NamedAccount & { id: string })[] }) {
	const t = useT();
	const account = accounts.find((each) => each.id === choice.accountId);
	const ordinal = account ? accountOrdinal(accounts, account, choice.model.provider) : null;
	return (
		<span className="min-w-0 break-words">
			{choice.modelLabel ?? `${choice.model.provider}/${choice.model.id}`}
			{" · "}
			{choice.thinkingLevel ? t(effortLabelKey(choice.thinkingLevel)) : t("subagentRoles.effortDefault")}
			{" · "}
			{isAutoChoice(choice) ? t("subagentRoles.auto") : account || choice.accountLabel ? <HarnessAccountName account={account ?? { label: choice.accountLabel! }} provider={choice.model.provider} ordinal={ordinal} /> : t("subagentRoles.accountGone")}
		</span>
	);
}
