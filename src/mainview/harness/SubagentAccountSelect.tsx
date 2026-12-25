import type { NamedAccount } from "../../shared/harness-account-label";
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

/** A provider's accounts as its subagents use them: each by the sign-in that would pay. */
function useProviderAccounts(provider: string): (NamedAccount & { id: string })[] {
	const accounts = useHarnessAccounts(true)?.accounts ?? [];
	return accounts.map((account) => {
		const own = account.signIns.filter((signIn) => providerFamily(signIn.provider) === provider);
		const plans = own.filter((signIn) => signIn.type !== "api_key");
		return { ...account, signIns: plans.length ? plans : own };
	});
}

export function SubagentAccountName({ provider, option }: { provider: string; option: SubagentAccountOption }) {
	const accounts = useProviderAccounts(provider);
	const account = accounts.find((each) => each.id === option.accountId);
	return <HarnessAccountName account={account ?? option} provider={provider} ordinal={account ? accountOrdinal(accounts, account, provider) : null} />;
}

/** Which of a provider's accounts does the work, and how each pays. */
export function SubagentAccountSelect({ id, provider, options, value, onChange, ariaLabel }: { id: string; provider: string; options: readonly SubagentAccountOption[]; value: string | null; onChange: (accountId: string) => void; ariaLabel: string }) {
	const t = useT();
	const accounts = useProviderAccounts(provider);
	const limits = useAgentRateLimitsReport();
	return (
		<div className="min-w-0 flex-1 basis-80" data-testid={`subagent-account-${provider}`}>
			<Select
				id={id}
				ariaLabel={ariaLabel}
				value={value ?? ""}
				placeholder={t("subagentRoles.accountChoose")}
				options={options.map((option) => ({ value: option.accountId, label: harnessAccountText(t, accounts.find((each) => each.id === option.accountId) ?? option, provider) }))}
				onChange={onChange}
				growList
				blockOptions
				privateValues
				renderOption={({ value: accountId }, where) => {
					const account = accounts.find((each) => each.id === accountId);
					const option = options.find((each) => each.accountId === accountId);
					if (!account) return option && <SubagentAccountName provider={provider} option={option} />;
					const [signIn] = account.signIns ?? [];
					return (
						<span className="flex flex-col gap-1 text-xs font-normal">
							<HarnessAccountIdentity wrap={where === "trigger" ? "clipped" : true} account={account} signIns={signIn ? [signIn] : []} ordinal={accountOrdinal(accounts, account, provider)} />
							<HarnessAccountLimits report={limits} accountId={accountId} signIn={signIn} compact={where === "trigger"} />
						</span>
					);
				}}
				triggerClassName={`min-h-9 ${TOUCH_TARGET}`}
			/>
		</div>
	);
}
