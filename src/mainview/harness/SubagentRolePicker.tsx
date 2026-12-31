import { providerFamily } from "../../shared/harness-accounts";
import { isHarnessThinkingLevel } from "../../shared/harness-conversation";
import { type FollowsChat, followsChat, type HarnessSubagentRole, type SubagentProvider, type SubagentRolePick, type UsableModel } from "../../shared/harness-subagent-roles";
import Select from "../components/Select";
import { useT } from "../i18n";
import { EffortSelect } from "./EffortSelect";
import { listsKnown, subscriptionRoutes } from "./launch-routes";
import { type ModelEntry, modelKey } from "./model-routes";
import { TOUCH_TARGET } from "./touch-target";
import { FOLLOWS_NAME } from "./subagent-roles";
import type { Dev3Launch } from "./use-dev3-launch";

const NOBODY = "";

export const canDo = (role: HarnessSubagentRole, entry: ModelEntry) => role !== "vision" || entry.routes.some((route) => route.option.images);

/** What the first question for a role starts on: the default account's own default model, or null while no list came. */
export function suggestedPick(role: HarnessSubagentRole, { entries, current }: Dev3Launch): SubagentRolePick | null {
	const able = entries.filter((entry) => canDo(role, entry));
	const own = able.flatMap((entry) => entry.routes.filter((route) => route.account.id === current.account?.id));
	const option = (own.find((route) => route.option.isDefault) ?? own[0])?.option ?? able[0]?.option;
	return option ? { model: { provider: option.provider, id: option.id }, thinkingLevel: null } : null;
}

interface SubagentRolePickerProps {
	/** Every signed-in account's models. */
	launch: Dev3Launch;
	role: HarnessSubagentRole;
	/** `modelLabel` names a model no account lists now. */
	value: (SubagentRolePick & { modelLabel?: string }) | FollowsChat | null;
	/** Without it the role cannot follow the chat here. */
	onFollow?: (how: FollowsChat) => void;
	onChange: (pick: SubagentRolePick | null) => void;
	idPrefix: string;
	/** The row that takes the choice back; without it the field starts empty and cannot be emptied again. */
	none?: string;
	/** The inherited role also takes its effort from the chat. */
	noneFollowsChat?: boolean;
	/** Offers these alone, and says which a key would pay for. */
	usable?: readonly UsableModel[];
	/** Names the accounts whose lists say what a model can do. */
	providers?: readonly SubagentProvider[];
}

/** One role's model and effort. The account is the provider's, chosen elsewhere. */
export function SubagentRolePicker({ launch, role, value: selection, onChange, onFollow, idPrefix, none, noneFollowsChat, usable, providers }: SubagentRolePickerProps) {
	const t = useT();
	const offered = (entry: ModelEntry) => usable?.find((each) => modelKey(each.model) === entry.key);
	const able = launch.entries.filter((entry) => (usable ? offered(entry) : canDo(role, entry)));
	const nameOf = (entry: ModelEntry) => (entry.hint && entry.hint !== entry.section ? `${entry.label} · ${entry.hint}` : entry.label);
	const accountOf = (entry: ModelEntry) => providers?.find((each) => each.provider === providerFamily(entry.option.provider))?.chosen;
	/** The model as the provider's own account runs it, else on a subscription. */
	const optionOf = (entry: ModelEntry) => {
		const chosen = accountOf(entry);
		return (entry.routes.find((route) => route.account.id === chosen) ?? entry.routes.find((route) => route.billing === "subscription"))?.option ?? entry.option;
	};
	const value = followsChat(selection) ? null : selection;
	const key = followsChat(selection) ? selection : value ? modelKey(value.model) : NOBODY;
	const picked = able.find((entry) => entry.key === key);
	const levels = picked ? (optionOf(picked).thinkingLevels ?? []).filter(isHarnessThinkingLevel) : [];
	const { thinkingLevel = null } = value ?? {};
	if (thinkingLevel && !levels.includes(thinkingLevel)) levels.push(thinkingLevel);
	const chosen = picked && accountOf(picked);
	const routes = !picked || !providers ? []
		: chosen != null ? picked.routes.filter(({ account, option }) => account.id === chosen && !option.unlisted)
		: listsKnown(launch.lists) ? subscriptionRoutes(picked) : [];
	const pickModel = (next: string) => {
		if (followsChat(next)) return onFollow?.(next);
		const entry = able.find((each) => each.key === next);
		if (!entry) return next === NOBODY && selection ? onChange(null) : undefined;
		const { provider, id, thinkingLevels } = optionOf(entry);
		onChange({ model: { provider, id }, thinkingLevel: thinkingLevel && thinkingLevels?.includes(thinkingLevel) ? thinkingLevel : null });
	};
	return (
		<div className="flex min-w-0 flex-1 basis-80 flex-wrap gap-2">
			<div className="min-w-0 flex-[2] basis-44">
				<Select
					id={`${idPrefix}-model`}
					ariaLabel={t("launch.model")}
					value={key}
					placeholder={t("harness.modelChoose")}
					options={[
						...(none ? [{ value: NOBODY, label: none }] : []),
						...(onFollow ? (["lower", "inherit"] as const).map((how) => ({ value: how, label: t(FOLLOWS_NAME[how]) })) : []),
						...able.map((entry) => ({ value: entry.key, label: offered(entry)?.paid ? t("subagentRoles.paidModel", { model: nameOf(entry) }) : nameOf(entry), section: entry.section })),
						...(value && !picked ? [{ value: key, label: value.modelLabel ?? value.model.id }] : []),
					]}
					onChange={pickModel}
					growList
					searchable
					matchOn="label"
					searchPlaceholder={t("launch.searchModels")}
					emptyLabel={t("launch.modelNoMatch")}
					triggerClassName={`min-h-9 ${TOUCH_TARGET}`}
				/>
				{(followsChat(selection) || (!selection && noneFollowsChat)) && <p className="mt-1 text-xs text-fg-2">{t("subagentRoles.sessionEffort")}</p>}
				{followsChat(selection) && role === "vision" && <p className="mt-1 text-xs text-fg-2 text-pretty">{t("subagentRoles.sessionVision")}</p>}
			</div>
			{value && levels.length > 0 && (
				<div className="min-w-0 flex-1 basis-52">
					<EffortSelect
						id={`${idPrefix}-effort`}
						value={thinkingLevel}
						levels={levels}
						routes={routes}
						onChange={(next) => onChange({ model: value.model, thinkingLevel: next })}
						triggerClassName={`min-h-9 ${TOUCH_TARGET}`}
					/>
				</div>
			)}
		</div>
	);
}
