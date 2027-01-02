import type { NamedAccount } from "../../shared/harness-account-label";
import { AUTO_ACCOUNT_ID } from "../../shared/agent-accounts";
import { providerFamily } from "../../shared/harness-accounts";
import type { SubagentAccountOption } from "../../shared/harness-subagent-roles";
import Select from "../components/Select";
import { useT } from "../i18n";
import { useAgentRateLimitsReport } from "../hooks/useAgentRateLimitsReport";
import { HarnessAccountIdentity, HarnessAccountLimits } from "./HarnessAccountCard";
import HarnessAccountName, { harnessAccountText } from "./HarnessAccountName";
import { accountOrdinal } from "./model-routes";
import { TOUCH_TARGET } from "./touch-target";
import { useHarnessAccounts } from "./use-harness-accounts";

/** A provider's accounts as its subagents use them: each by the sign-in that would pay, which is the plan unless its option says the key. */
function useProviderAccounts(provider: string, options: readonly SubagentAccountOption[]): (NamedAccount & { id: string })[] {
	const accounts = useHarnessAccounts(true)?.accounts ?? [];
	return accounts.map((account) => {
		const own = account.signIns.filter((signIn) => providerFamily(signIn.provider) === provider);
		const byKey = options.find((option) => option.accountId === account.id)?.payment === "api";
		const paying = own.filter((signIn) => (signIn.type === "api_key") === byKey);
		return { ...account, signIns: paying.length ? paying : own };
	});
}

export function SubagentAccountName({ provider, option }: { provider: string; option: SubagentAccountOption }) {
	const accounts = useProviderAccounts(provider, [option]);
	const account = accounts.find((each) => each.id === option.accountId);
	return <HarnessAccountName account={account ?? option} provider={provider} ordinal={account ? accountOrdinal(accounts, account, provider) : null} />;
}

/** One account with its sign-in and usage, as a list row, the closed field, or alone where there is nothing to pick. `among`: the list it is told apart from. */
export function SubagentAccountFacts({ provider, option, among, compact = false }: { provider: string; option: SubagentAccountOption; among?: readonly SubagentAccountOption[]; compact?: boolean }) {
	const accounts = useProviderAccounts(provider, among ?? [option]);
	const limits = useAgentRateLimitsReport();
	const account = accounts.find((each) => each.id === option.accountId);
	if (!account) return <SubagentAccountName provider={provider} option={option} />;
	const [signIn] = account.signIns ?? [];
	return (
		<span className="flex flex-col gap-1 text-xs font-normal">
			<HarnessAccountIdentity wrap={compact ? "clipped" : true} account={account} signIns={signIn ? [signIn] : []} ordinal={accountOrdinal(accounts, account, provider)} />
			<HarnessAccountLimits report={limits} accountId={account.id} signIn={signIn} compact={compact} />
		</span>
	);
}

/** Which of a provider's accounts does the work, and how each pays; with `auto`, Auto is the first row. Its parent must be a row: the basis is a width. */
export function SubagentAccountSelect({ id, provider, options, value, onChange, ariaLabel, auto }: { auto?: true; id: string; provider: string; options: readonly SubagentAccountOption[]; value: string | null; onChange: (accountId: string) => void; ariaLabel: string }) {
	const t = useT();
	const accounts = useProviderAccounts(provider, options);
	return (
		<div className="min-w-0 flex-1 basis-80" data-testid={`subagent-account-${provider}`}>
			<Select
				id={id}
				ariaLabel={ariaLabel}
				value={value ?? ""}
				placeholder={t("subagentRoles.accountChoose")}
				options={[...(auto ? [{ value: AUTO_ACCOUNT_ID, label: t("subagentRoles.accountAuto") }] : []), ...options.map((option) => ({ value: option.accountId, label: harnessAccountText(t, accounts.find((each) => each.id === option.accountId) ?? option, provider) }))]}
				onChange={onChange}
				growList
				blockOptions
				privateValues
				renderOption={({ value: accountId, label }, where) => {
					if (accountId === AUTO_ACCOUNT_ID) return <span className="flex flex-col gap-0.5"><span className="font-medium">{label}</span><span className="text-xs font-normal text-fg-2 text-pretty">{t(options.every((option) => option.payment === "api") ? "subagentRoles.accountChoose" : "subagentRoles.accountAutoDesc")}</span></span>;
					const option = options.find((each) => each.accountId === accountId);
					return option && <SubagentAccountFacts provider={provider} option={option} among={options} compact={where === "trigger"} />;
				}}
				triggerClassName={`min-h-9 ${TOUCH_TARGET}`}
			/>
		</div>
	);
}
