import { useId, useState } from "react";
import { harnessProviderName, providerFamily } from "../../shared/harness-accounts";
import type { HarnessModelRef } from "../../shared/harness-conversation";
import type { SubagentAccountOption, SubagentMoves, SubagentProvider, SubagentRolePick, SubagentSetupAnswer, SubagentSetupItem } from "../../shared/harness-subagent-roles";
import { type TFunction, useLocale, useT } from "../i18n";
import { type ModelEntry, modelKey, type ModelRoute } from "./model-routes";
import { SetupChoice } from "./SetupChoice";
import { SubagentAccountFacts, SubagentAccountSelect } from "./SubagentAccountSelect";
import { ROLE_NAME } from "./subagent-roles";
import { canDo, SubagentRolePicker } from "./SubagentRolePicker";
import { TOUCH_TARGET } from "./touch-target";
import type { Dev3Launch } from "./use-dev3-launch";

type Keeps = NonNullable<SubagentSetupItem["keeps"]>;

const rolesText = (t: TFunction, locale: string, { roles }: Keeps) => new Intl.ListFormat(locale).format(roles.map((role) => t(role === "reviewer" ? "subagentRoles.builtInReviewer" : ROLE_NAME[role])));

/** What a pick changes beyond this start: nothing, unless the user keeps it for the role. */
export function useKeepEffect(keeps: Keeps | undefined, kept: boolean): string | null {
	const t = useT();
	const [locale] = useLocale();
	return keeps && kept ? t(keeps.scope === "chat" ? "subagentRoles.keepEffectChat" : "subagentRoles.keepEffect", { roles: rolesText(t, locale, keeps) }) : null;
}

export function KeepModel({ keeps, checked, disabled, onChange }: { keeps: Keeps; checked: boolean; disabled: boolean; onChange: (kept: boolean) => void }) {
	const t = useT();
	const [locale] = useLocale();
	return (
		<label className={`flex cursor-pointer items-center gap-2 text-sm text-fg ${TOUCH_TARGET}`}>
			<input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} data-testid="subagent-setup-keep" />
			{t(keeps.scope === "chat" ? "subagentRoles.keepChat" : "subagentRoles.keepShared", { roles: rolesText(t, locale, keeps) })}
		</label>
	);
}

/** The models an account can run now, each with only the accounts that can. */
export function movable(entries: readonly ModelEntry[], { out, images }: SubagentMoves): ModelEntry[] {
	return entries.flatMap((entry) => {
		const routes = entry.routes.filter(({ account, option, signIn }) => signIn && (!images || option.images) && !out.some((each) => each.accountId === account.id && each.provider === option.provider));
		return routes.length && canDo(images ? "vision" : "worker", entry) ? [{ ...entry, option: routes[0].option, routes }] : [];
	});
}

type Payer = SubagentAccountOption & { model: HarnessModelRef; route: ModelRoute };

/** The accounts that serve the model, subscriptions first; one with both ways to pay is its subscription. */
function accountsOf({ routes }: ModelEntry): Payer[] {
	const all = routes.map((route) => ({ route, model: { provider: route.option.provider, id: route.option.id }, accountId: route.account.id, label: route.account.label, payment: route.billing === "subscription" ? "subscription" as const : "api" as const }));
	const sorted = [...all.filter((each) => each.payment === "subscription"), ...all.filter((each) => each.payment === "api")];
	return sorted.filter((each, i) => sorted.findIndex((other) => other.accountId === each.accountId) === i);
}

/** Beside the wait for a limit: start now on another model, on an account the user sees and names. Nothing is picked for them. */
export function SubagentMove({ item, moves, entries, launch, providers, busy, main, onChange, onMove }: { item: SubagentSetupItem; moves: SubagentMoves; /** From `movable`. */ entries: ModelEntry[]; launch: Dev3Launch; /** Null while the settings are not read. */ providers: readonly SubagentProvider[] | null; busy: boolean; /** Nothing else on the card starts it. */ main: boolean; onChange: () => void; onMove: (answer: Omit<SubagentSetupAnswer, "key">) => void }) {
	const t = useT();
	const id = useId();
	const [pick, setPick] = useState<SubagentRolePick | null>(null);
	/** With how it pays: when that account can no longer do it, the user picks anew instead of getting the next one. */
	const [payer, setPayer] = useState<Pick<SubagentAccountOption, "accountId" | "payment"> | null>(null);
	/** What the box said when it was ticked: another role that joins the card is not kept by that tick. */
	const [keepSaid, setKeepSaid] = useState<string | null>(null);
	const keep = keepSaid !== null && keepSaid === JSON.stringify(item.keeps);
	const kept = useKeepEffect(item.keeps, keep);
	const entry = pick && entries.find((each) => each.key === modelKey(pick.model));
	const accounts = entry ? accountsOf(entry) : [];
	const account = accounts.find((each) => each.accountId === payer?.accountId && each.payment === payer.payment);
	const provider = pick ? providerFamily(pick.model.provider) : "";
	const paid = account?.payment === "api";
	const count = moves.jobs.length;
	const settings = providers?.find((each) => each.provider === provider);
	const chosen = settings?.options.find((each) => each.accountId === settings.chosen);
	// A provider that is not listed has one subscription: later subagents take it too.
	const stays = !providers || (!settings && !paid) || (chosen?.accountId === account?.accountId && chosen?.payment === account?.payment);
	const later = stays ? "" : ` ${t(paid && (settings?.chosen ?? null) === null ? "subagentRoles.keepKey" : "subagentRoles.keepAccount")}`;
	/** Each model as the account that pays has it: its efforts are the ones offered. */
	const offered = entries.map((each) => {
		const { route } = (each === entry && account) || accountsOf(each)[0];
		return { ...each, option: route.option, routes: [route] };
	});
	return (
		<div role="group" aria-labelledby={id} className="flex min-w-0 flex-col gap-2 border-t border-edge pt-3" data-testid="subagent-move">
			<h5 id={id} className="text-sm font-semibold text-fg">{t.plural("subagentRoles.moveHeading", count)}</h5>
			{count < item.jobs.length && <p className="break-words text-xs text-fg-2">{t.plural("subagentRoles.waiting", count, { jobs: item.jobs.filter((job) => moves.jobs.includes(job.id)).map((job) => job.label).join(", ") })}</p>}
			<div className="flex min-w-0">
				<SubagentRolePicker launch={{ ...launch, entries: offered }} role={moves.images ? "vision" : "worker"} idPrefix={id} value={account ? pick : null} providers={account ? [{ provider, options: accounts, chosen: account.accountId }] : []} onChange={(next) => {
					if (!next || !pick || !account || modelKey(next.model) !== modelKey(pick.model)) {
						const to = next && entries.find((each) => each.key === modelKey(next.model));
						setPayer(to ? accountsOf(to)[0] : null);
						setKeepSaid(null);
					}
					setPick(next);
					onChange();
				}} />
			</div>
			{pick && account && <>
				<div className="flex min-w-0 flex-col gap-1">
					<p className="text-xs font-semibold text-fg">{t("subagentRoles.accountPays")}</p>
					{accounts.length > 1
						? <div className="flex min-w-0"><SubagentAccountSelect id={`${id}-account`} ariaLabel={t("subagentRoles.accountPays")} provider={provider} options={accounts} value={account.accountId} onChange={(next) => {
							const to = accounts.find((each) => each.accountId === next) ?? null;
							setPayer(to);
							if (pick.thinkingLevel && !to?.route.option.thinkingLevels?.includes(pick.thinkingLevel)) setPick({ ...pick, thinkingLevel: null });
							onChange();
						}} /></div>
						: <SubagentAccountFacts provider={provider} option={account} />}
					<p id={`${id}-note`} className="text-xs text-fg-2 text-pretty">{t(paid ? "subagentRoles.noteKey" : "subagentRoles.noteSubscription", { provider: harnessProviderName(provider) })}</p>
				</div>
				{item.keeps && <KeepModel keeps={item.keeps} checked={keep} disabled={busy} onChange={(on) => {
					setKeepSaid(on ? JSON.stringify(item.keeps) : null);
					onChange();
				}} />}
				<div className="grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,14rem),1fr))]">
					{/* No main button where the answer costs money. */}
					<SetupChoice primary={main && !paid} disabled={busy} onClick={() => onMove({ pick: { ...pick, model: account.model }, accountId: account.accountId, payment: account.payment, jobs: moves.jobs, ...(keep && item.keeps ? { keep: item.keeps.scope } : {}) })} aria-describedby={`${id}-note`} label={t.plural(paid ? "subagentRoles.movePay" : "subagentRoles.moveStart", count)} effect={kept ? `${kept}${later}` : t("subagentRoles.moveOnce")} data-testid="subagent-move-start" />
				</div>
			</>}
		</div>
	);
}
