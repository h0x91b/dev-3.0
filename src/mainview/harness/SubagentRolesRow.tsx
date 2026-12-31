import { useEffect, useState } from "react";
import { SUBAGENT_ROLES, type SubagentRoleSettings, defaultRoleChoice, roleChoice } from "../../shared/harness-subagent-roles";
import { useT } from "../i18n";
import { api } from "../rpc";
import { POPOVER_TOUCH_TARGET } from "./touch-target";

/** The model menu's way to who does the work of this chat's subagents. Read when the menu opens, never before. */
export function SubagentRolesRow({ projectId, taskId, opens, onOpen }: { projectId: string; taskId: string; opens: number; onOpen: () => void }) {
	const t = useT();
	const [settings, setSettings] = useState<SubagentRoleSettings | null>(null);
	useEffect(() => {
		if (opens === 0) return;
		let live = true;
		Promise.resolve()
			.then(() => api.request.getHarnessSubagentRoles({ projectId, taskId }))
			.then((next) => live && setSettings(next), () => live && setSettings(null));
		return () => {
			live = false;
		};
	}, [opens, projectId, taskId]);
	const chosen = settings ? SUBAGENT_ROLES.filter((role) => roleChoice(settings, role).choice !== defaultRoleChoice(role)).length : 0;
	const own = !!settings && SUBAGENT_ROLES.some((role) => settings.chat[role]);
	return (
		<button type="button" onClick={onOpen} className={`!min-h-[34px] !py-1.5 ${POPOVER_TOUCH_TARGET}`} data-testid="harness-settings-subagents">
			<span className="shrink-0 text-fg">{t("subagentRoles.title")}</span>
			<span className="ms-auto flex min-w-0 items-center gap-2 text-xs tabular-nums text-fg-2">
				{settings && <span className="min-w-0 truncate">{own ? t("subagentRoles.rowOwn") : chosen ? t("subagentRoles.rowChosen", { chosen: String(chosen), total: String(SUBAGENT_ROLES.length) }) : t("subagentRoles.defaults")}</span>}
				<span aria-hidden className="w-3 shrink-0 text-center">›</span>
			</span>
		</button>
	);
}
