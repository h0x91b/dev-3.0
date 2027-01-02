import { useId, useRef, useState } from "react";
import { AUTO_ACCOUNT_ID } from "../../shared/agent-accounts";
import { harnessProviderName } from "../../shared/harness-accounts";
import type { HarnessModelOption } from "../../shared/harness-conversation";
import { lowerClassModel } from "../../shared/lower-class-model";
import { defaultRoleChoice, followsChat, type RouteProblem, type SubagentRoleSelection, SUBAGENT_ROLES, type SubagentRoleView } from "../../shared/harness-subagent-roles";
import { useT } from "../i18n";
import { api } from "../rpc";
import { HarnessAccountsContext, StoredAccountName } from "./HarnessAccountName";
import { ACCOUNT_SLOT, withAccount } from "./HarnessRoutes";
import { ROLE_BUTTON } from "./role-buttons";
import { OwnSubagents } from "./OwnSubagents";
import { RoleInstructionsField } from "./RoleInstructionsField";
import { SubagentAccountSelect } from "./SubagentAccountSelect";
import { type ChatIds, ROLE_DESCRIPTION, ROLE_NAME, roleModelName, RouteProblemText, useSubagentRoles } from "./subagent-roles";
import { canDo, SubagentRolePicker } from "./SubagentRolePicker";
import { useDev3Launch } from "./use-dev3-launch";
import { useHarnessAccounts } from "./use-harness-accounts";

const ROW = "flex min-w-0 flex-col gap-2 p-3";
const LINE = "flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2";

/**
 * Every role's model and effort, or how it follows its chat: for all chats, or with `ids` one chat's own over that. A pick is saved at
 * once; `chatModel` is what that chat runs on, when known, and `chatModels` what its account offers. The shared list also says, for a provider with several accounts or a paid one, whether Auto takes one or which one they keep to.
 */
export function SubagentRoleList({ ids, chatModel, chatModels = [] }: { ids: ChatIds; chatModel?: HarnessModelOption | null; chatModels?: readonly HarnessModelOption[] }) {
	const t = useT();
	const id = useId();
	const accounts = useHarnessAccounts(true)?.accounts ?? [];
	const { settings, setSettings, reload } = useSubagentRoles(ids);
	const launch = useDev3Launch(true, { configId: null });
	const [failure, setFailure] = useState<{ row: string; problem: RouteProblem | string } | null>(null);
	const saving = useRef(false);

	if (settings === "failed") {
		return (
			<p role="alert" className="flex flex-wrap items-center gap-3 text-sm text-danger">
				{t("subagentRoles.loadFailed")}
				<button type="button" className={ROLE_BUTTON} onClick={() => void reload()}>{t("subagentRoles.retry")}</button>
			</p>
		);
	}
	if (!settings) return <p className="text-sm text-fg-3">{t("subagentRoles.loading")}</p>;

	const save = async (row: string, send: () => Promise<{ settings: SubagentRoleView } | { problem: RouteProblem }>) => {
		if (saving.current) return;
		saving.current = true;
		setFailure(null);
		try {
			const result = await send();
			if ("problem" in result) setFailure({ row, problem: result.problem });
			else setSettings(result.settings);
		} catch (err) {
			setFailure({ row, problem: t("subagentRoles.saveFailed", { error: String((err as Error)?.message ?? err) }) });
		} finally {
			saving.current = false;
		}
	};
	const problem = (row: string) => failure?.row === row && (
		<p role="alert" className="text-xs text-danger text-pretty" data-testid={`subagent-${row}-problem`}>
			{typeof failure.problem === "string" ? failure.problem : <HarnessAccountsContext.Provider value={accounts}><RouteProblemText problem={failure.problem} /></HarnessAccountsContext.Provider>}
		</p>
	);
	const { shared, chat } = settings;
	const several = ids ? [] : settings.providers;
	const chatKeys = ids ? [] : settings.chatKeys;
	return (
		<div className="flex min-w-0 flex-col gap-5">
			<ul className="divide-y divide-edge rounded-xl border border-edge">
				{SUBAGENT_ROLES.map((role) => {
					const choice = (ids ? chat : shared)[role] ?? null;
					const forAll = ids ? shared[role] : undefined;
					const value = choice ?? (forAll ? null : defaultRoleChoice(role));
					const choose = (pick: SubagentRoleSelection | null) => void save(`role-${role}`, () => api.request.setHarnessSubagentRole({ ...(ids ?? {}), scope: ids ? "chat" : "shared", role, pick }));
					const inForce = choice ?? forAll ?? defaultRoleChoice(role);
					const runs = chatModel && (inForce === "lower" ? lowerClassModel(chatModel, chatModels) ?? chatModel : inForce === "inherit" ? chatModel : null);
					const blind = role === "vision" && runs && !runs.images ? runs.name : null;
					return (
						<li key={role} className={ROW} data-testid={`subagent-role-${role}`}>
							<div role="group" aria-labelledby={`${id}-${role}`} className={LINE}>
								<div className="min-w-0 flex-1 basis-56">
									<p id={`${id}-${role}`} className="text-sm font-semibold text-fg">{t(ROLE_NAME[role])}</p>
									<p className="text-xs text-fg-3 text-pretty">{t(ROLE_DESCRIPTION[role])}</p>
								</div>
								<SubagentRolePicker
									launch={launch}
									role={role}
									idPrefix={`${id}-${role}`}
									value={value}
									none={forAll && t("subagentRoles.inherit", { model: roleModelName(t, forAll) })}
									noneFollowsChat={followsChat(forAll)}
									providers={settings.providers}
									onChange={choose}
									onFollow={choose}
								/>
							</div>
							{blind && launch.settled && <p className="text-xs text-warning-strong text-pretty" data-testid="subagent-vision-blind">{t(launch.entries.some((entry) => canDo(role, entry)) ? "subagentRoles.sessionBlind" : "subagentRoles.sessionBlindNone", { model: blind })}</p>}
							{problem(`role-${role}`)}
							{!ids && <RoleInstructionsField role={role} saved={settings.instructions?.[role] ?? ""} />}
						</li>
					);
				})}
			</ul>
			<p className="-mt-3 text-sm text-fg-2 text-pretty" data-testid="subagent-session-note">{t("subagentRoles.sessionHint")}</p>
			{!ids && <OwnSubagents launch={launch} settings={settings} />}
			{several.length + chatKeys.length > 0 && (
				<section aria-labelledby={`${id}-accounts`} data-testid="subagent-accounts">
					<h4 id={`${id}-accounts`} className="text-sm font-semibold text-fg">{t("subagentRoles.accountsTitle")}</h4>
					<p className="mb-2 mt-0.5 text-sm text-fg-3 text-pretty">{t("subagentRoles.accountsDesc")}</p>
					<ul className="divide-y divide-edge rounded-xl border border-edge">
						{several.map(({ provider, options, chosen, before }) => (
							<li key={provider} className={ROW}>
								<div className={LINE}>
									<div className="min-w-0 flex-1 basis-56">
										<p className="text-sm font-semibold text-fg">{harnessProviderName(provider)}</p>
										{before && (
											<p className="text-xs text-fg-3 text-pretty" data-testid={`subagent-account-before-${provider}`}>
												<HarnessAccountsContext.Provider value={accounts}>{withAccount(t("subagentRoles.accountBefore", { account: ACCOUNT_SLOT }), <StoredAccountName accountId={before.accountId} stored={before.label} provider={provider} />)}</HarnessAccountsContext.Provider>
											</p>
										)}
									</div>
									<SubagentAccountSelect
										id={`${id}-account-${provider}`}
										ariaLabel={t("subagentRoles.accountOf", { provider: harnessProviderName(provider) })}
										provider={provider}
										options={options}
										auto
										value={chosen ?? AUTO_ACCOUNT_ID}
										onChange={(accountId) => void save(`account-${provider}`, () => api.request.setHarnessSubagentAccount({ provider, accountId }))}
									/>
								</div>
								{problem(`account-${provider}`)}
							</li>
						))}
						{chatKeys.map(({ provider, accountId, label }) => (
							<li key={`${provider}-${accountId}`} className={ROW} data-testid={`subagent-chat-key-${accountId}`}>
								<div className={LINE}>
									<div className="min-w-0 flex-1 basis-56">
										<p className="text-sm font-semibold text-fg">{harnessProviderName(provider)}</p>
										<p id={`${id}-chat-key-${accountId}`} className="text-xs text-fg-2 text-pretty">
											<HarnessAccountsContext.Provider value={accounts}>{withAccount(t("subagentRoles.chatKey", { account: ACCOUNT_SLOT }), <StoredAccountName accountId={accountId} stored={label} provider={provider} />)}</HarnessAccountsContext.Provider>
										</p>
									</div>
									<button type="button" className={ROLE_BUTTON} aria-describedby={`${id}-chat-key-${accountId}`} onClick={() => void save(`chat-key-${accountId}`, () => api.request.forgetHarnessChatKey({ provider, accountId }))}>{t("subagentRoles.chatKeyForget")}</button>
								</div>
								{problem(`chat-key-${accountId}`)}
							</li>
						))}
					</ul>
				</section>
			)}
		</div>
	);
}
