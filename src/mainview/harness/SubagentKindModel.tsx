import type { ComponentProps } from "react";
import { KIND_ACCESS_ROLE, type SubagentKindAccess, type SubagentKindChoice } from "../../shared/harness-subagent-kinds";
import { roleChoice, type SubagentRoleView } from "../../shared/harness-subagent-roles";
import { useT } from "../i18n";
import { modelKey } from "./model-routes";
import type { SubagentKindForm } from "./SubagentKindForm";
import { SubagentRolePicker } from "./SubagentRolePicker";
import { sameAsRole } from "./subagent-kinds";
import { type ChatIds, useSubagentRoles } from "./subagent-roles";
import { type Dev3Launch, useDev3Launch } from "./use-dev3-launch";

interface SubagentKindModelProps {
	access: SubagentKindAccess;
	choice: SubagentKindChoice | null;
	onChange: (choice: SubagentKindChoice | null) => void;
	idPrefix: string;
	launch: Dev3Launch;
	settings: SubagentRoleView | null;
}

/** An own subagent's model and effort, or the role it follows, with a word when that model cannot do it now. */
export function SubagentKindModel({ access, choice, onChange, idPrefix, launch, settings }: SubagentKindModelProps) {
	const t = useT();
	const role = KIND_ACCESS_ROLE[access];
	const followed = settings && roleChoice(settings, role)?.choice;
	const entry = choice && launch.entries.find((each) => each.key === modelKey(choice.model));
	const model = choice?.modelLabel ?? choice?.model.id ?? "";
	const problem = !choice || !launch.settled ? null
		: !entry ? t("subagentKinds.modelGone", { model })
		: access === "images" && !entry.routes.some((route) => route.option.images) ? t("subagentRoles.problemImages", { model }) : null;
	return (
		<div className="min-w-0 flex-1 basis-80 space-y-1.5">
			<SubagentRolePicker
				launch={launch}
				role={role}
				idPrefix={idPrefix}
				value={choice}
				none={sameAsRole(t, access, followed === "inherit" ? t("subagentRoles.session") : followed ? followed.modelLabel ?? followed.model.id : undefined)}
				providers={settings?.providers ?? []}
				onChange={(pick) => {
					const label = pick && launch.entries.find((each) => each.key === modelKey(pick.model))?.label;
					onChange(pick && { ...pick, ...(label ? { modelLabel: label } : {}) });
				}}
			/>
			{problem && <p className="text-xs text-warning-strong text-pretty" data-testid="subagent-kind-model-problem">{problem}</p>}
		</div>
	);
}

/** The form's model field where no list of roles is on screen: in a chat, over that chat's own choices. */
export function useKindModelField(ids: ChatIds): ComponentProps<typeof SubagentKindForm>["renderModel"] {
	const { settings } = useSubagentRoles(ids);
	const launch = useDev3Launch(true, { configId: null });
	return (field) => <SubagentKindModel {...field} launch={launch} settings={settings === "failed" ? null : settings} />;
}
