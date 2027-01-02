import { type ReactNode, useCallback, useEffect, useState } from "react";
import { harnessProviderName } from "../../shared/harness-accounts";
import { type AccountAsk, followsChat, type FollowsChat, type HarnessSubagentRole, type StoredRole, type SubagentRoleView, type SubagentRoute, type SubagentSetupItem } from "../../shared/harness-subagent-roles";
import { type TFunction, type TranslationKey, useLocale, useT } from "../i18n";
import { api } from "../rpc";
import { useStreamerMode } from "../streamer-mode";
import { effortLabelKey } from "./effort-labels";
import { StoredAccountName, useStoredAccountText } from "./HarnessAccountName";
import { ACCOUNT_SLOT, withAccount } from "./HarnessRoutes";

/** The chat whose own choices are read; null reads only the ones every chat shares. */
export type ChatIds = { projectId: string; taskId: string } | null;

export const ROLE_NAME: Record<HarnessSubagentRole, TranslationKey> = { worker: "subagentRoles.worker", scout: "subagentRoles.scout", vision: "subagentRoles.vision", reviewer: "subagentRoles.reviewer" };
export const ROLE_DESCRIPTION: Record<HarnessSubagentRole, TranslationKey> = { worker: "subagentRoles.workerDesc", scout: "subagentRoles.scoutDesc", vision: "subagentRoles.visionDesc", reviewer: "subagentRoles.reviewerDesc" };
export const FOLLOWS_NAME: Record<FollowsChat, TranslationKey> = { lower: "subagentRoles.lower", inherit: "subagentRoles.session" };

/** What a role runs on, in the words of its list. */
export const roleModelName = (t: TFunction, choice: StoredRole): string => (followsChat(choice) ? t(FOLLOWS_NAME[choice]) : choice.modelLabel ?? choice.model.id);

const ROLES_EVENT = "rpc:harnessSubagentRolesChanged";
const ACCOUNTS_EVENT = "rpc:harnessAccountsChanged";
const SETUP_EVENT = "rpc:harnessSubagentSetupChanged";

/** The saved choices, kept current; null until read, "failed" when the read failed. */
export function useSubagentRoles(ids: ChatIds) {
	const [settings, setSettings] = useState<SubagentRoleView | "failed" | null>(null);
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
		/** A sign-in may have changed what an account pays by. */
		const onAccounts = () => {
			stop();
			stop = load();
		};
		window.addEventListener(ROLES_EVENT, onChange);
		window.addEventListener(ACCOUNTS_EVENT, onAccounts);
		return () => {
			stop();
			window.removeEventListener(ACCOUNTS_EVENT, onAccounts);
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
export function RouteProblemText({ problem }: { problem: Exclude<AccountAsk, { code: "key" }> }) {
	const t = useT();
	const [locale] = useLocale();
	return <>{routeProblemText(t, locale, problem)}</>;
}

const shortTime = (locale: string, at: number) => new Date(at).toLocaleString(locale, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

function routeProblemText(t: TFunction, locale: string, problem: Exclude<AccountAsk, { code: "key" }>): ReactNode {
	const account = ACCOUNT_SLOT;
	// Signed out of the model's provider, it goes by what it still has.
	const named = (text: string) => ("account" in problem ? withAccount(text, <StoredAccountName accountId={problem.accountId} stored={problem.account} provider={problem.code === "signed-out" ? null : problem.provider} />) : text);
	switch (problem.code) {
		case "removed": return t("subagentRoles.problemRemoved");
		case "conflict": return named(t("subagentRoles.problemConflict", { account, provider: harnessProviderName(problem.provider ?? "") }));
		case "no-account": return t("subagentRoles.problemNoAccount", { provider: harnessProviderName(problem.provider) });
		case "failed": return t("subagentRoles.problemFailed");
		case "signed-out": return named(t("subagentRoles.problemSignedOut", { account, provider: harnessProviderName(problem.provider) }));
		case "refused": return named(t("subagentRoles.problemRefused", { account }));
		case "limit": return named(problem.until ? t("subagentRoles.problemLimitUntil", { account, time: shortTime(locale, problem.until) }) : t("subagentRoles.problemLimit", { account }));
		case "model": return named(t("subagentRoles.problemModel", { account, model: problem.model }));
		case "api-key": return named(t("subagentRoles.problemApiKey", { account, model: problem.model }));
		case "effort": return named(t("subagentRoles.problemEffort", { account, model: problem.model, effort: t(effortLabelKey(problem.effort)) }));
		case "no-session": return t("subagentRoles.problemNoSession");
		case "images": return t(problem.none ? "subagentRoles.problemImagesNone" : "subagentRoles.problemImages", { model: problem.model });
		case "auto-none": return t("subagentRoles.problemAutoNone", { model: problem.model });
		case "auto-excluded": return t("subagentRoles.problemAutoExcluded", { model: problem.model });
		case "auto-no-data": return t("subagentRoles.problemAutoNoData", { model: problem.model });
		case "auto-limits": {
			if (!problem.resetsAt) return t("subagentRoles.problemAutoLimits", { model: problem.model });
			return t("subagentRoles.problemAutoLimitsUntil", { model: problem.model, time: shortTime(locale, problem.resetsAt) });
		}
	}
}

/** What runs a subagent, on whose account, and that its parent was asked for it rather than its role. */
export function RouteSummary({ route, className }: { route: SubagentRoute; className: string }) {
	const t = useT();
	const { model, modelLabel, thinkingLevel, asked } = route;
	const streamer = useStreamerMode();
	const account = useStoredAccountText(route.accountId, route.accountLabel, model.provider);
	const text = `${modelLabel ?? model.id} · ${thinkingLevel ? t(effortLabelKey(thinkingLevel)) : t("subagentRoles.effortDefault")}`;
	// A native tooltip cannot blur its private part, so streamer mode leaves the account out of it.
	const title = [text, asked?.length ? t("subagentRoles.asked") : null, streamer ? null : account].filter(Boolean).join(" · ");
	return (
		<span className={className} title={title} data-testid="subagent-route-summary">
			{text}
			{!!asked?.length && <span className="text-accent"> · {t("subagentRoles.asked")}</span>}
			<span data-testid="subagent-route-account"> · <StoredAccountName accountId={route.accountId} stored={route.accountLabel} provider={model.provider} /></span>
		</span>
	);
}
