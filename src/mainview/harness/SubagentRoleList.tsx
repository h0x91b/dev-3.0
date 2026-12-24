import { useId, useRef, useState } from "react";
import { type HarnessSubagentRole, type RouteProblem, SUBAGENT_ROLES, type SubagentRolePick, roleChoice } from "../../shared/harness-subagent-roles";
import { useT } from "../i18n";
import { api } from "../rpc";
import { HarnessAccountsContext } from "./HarnessAccountName";
import { ROLE_BUTTON, ROLE_BUTTON_PRIMARY } from "./role-buttons";
import { type ChatIds, ROLE_DESCRIPTION, ROLE_NAME, RoleChoiceSummary, RouteProblemText, useSubagentRoles } from "./subagent-roles";
import { SubagentRolePicker } from "./SubagentRolePicker";
import { useHarnessAccounts } from "./use-harness-accounts";

/** The three roles and who does each: the choices every chat shares, or with `ids` one chat's own over them. Nothing is saved before Save. */
export function SubagentRoleList({ ids }: { ids: ChatIds }) {
	const t = useT();
	const id = useId();
	const { settings, setSettings, reload } = useSubagentRoles(ids);
	const accounts = useHarnessAccounts(true)?.accounts ?? [];
	const [editing, setEditing] = useState<HarnessSubagentRole | null>(null);
	const [pick, setPick] = useState<SubagentRolePick | null>(null);
	const [failure, setFailure] = useState<{ role: HarnessSubagentRole; problem: RouteProblem | string } | null>(null);
	const [saving, setSaving] = useState(false);
	const buttons = useRef<Partial<Record<HarnessSubagentRole, HTMLButtonElement | null>>>({});

	if (settings === "failed") {
		return (
			<p role="alert" className="flex flex-wrap items-center gap-3 text-sm text-danger">
				{t("subagentRoles.loadFailed")}
				<button type="button" className={ROLE_BUTTON} onClick={() => void reload()}>{t("subagentRoles.retry")}</button>
			</p>
		);
	}
	if (!settings) return <p className="text-sm text-fg-3">{t("subagentRoles.loading")}</p>;

	const close = (role: HarnessSubagentRole) => {
		setEditing(null);
		setFailure(null);
		requestAnimationFrame(() => buttons.current[role]?.focus());
	};
	const save = async (role: HarnessSubagentRole, next: SubagentRolePick | null) => {
		setSaving(true);
		setFailure(null);
		try {
			const result = await api.request.setHarnessSubagentRole({ ...(ids ?? {}), scope: ids ? "chat" : "shared", role, pick: next });
			if ("problem" in result) setFailure({ role, problem: result.problem });
			else {
				setSettings(result.settings);
				close(role);
			}
		} catch (err) {
			setFailure({ role, problem: t("subagentRoles.saveFailed", { error: String((err as Error)?.message ?? err) }) });
		} finally {
			setSaving(false);
		}
	};

	return (
		<HarnessAccountsContext.Provider value={accounts}>
		<ul className="divide-y divide-edge rounded-xl border border-edge">
			{SUBAGENT_ROLES.map((role) => {
				const found = roleChoice(settings, role);
				const own = ids ? !!settings.chat[role] : !!settings.shared[role];
				return (
					<li key={role} className="flex min-w-0 flex-col gap-3 p-3" data-testid={`subagent-role-${role}`} data-from={found?.from}>
						<div className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-2">
							<div className="min-w-0 flex-1 basis-56">
								<p id={`${id}-${role}`} className="text-sm font-semibold text-fg">{t(ROLE_NAME[role])}</p>
								<p className="text-xs text-fg-3 text-pretty">{t(ROLE_DESCRIPTION[role])}</p>
								<p className="mt-1.5 text-sm text-fg-2" data-testid={`subagent-role-${role}-choice`}>
									{found ? <RoleChoiceSummary choice={found.choice} accounts={accounts} /> : t("subagentRoles.notChosen")}
								</p>
								{ids && found && <p className="text-xs text-fg-3">{t(own ? "subagentRoles.fromChat" : "subagentRoles.fromShared")}</p>}
							</div>
							{editing !== role && (
								<div className="flex shrink-0 flex-wrap gap-2">
									{own && (
										<button type="button" disabled={saving} aria-describedby={`${id}-${role}`} className={ROLE_BUTTON} onClick={() => void save(role, null)} data-testid={`subagent-role-${role}-reset`}>
											{t(ids ? "subagentRoles.reset" : "subagentRoles.clear")}
										</button>
									)}
									<button
										type="button"
										ref={(element) => {
											buttons.current[role] = element;
										}}
										disabled={saving}
										aria-describedby={`${id}-${role}`}
										className={ROLE_BUTTON}
										onClick={() => {
											setPick(null);
											setFailure(null);
											setEditing(role);
										}}
										data-testid={`subagent-role-${role}-change`}
									>
										{t(found ? (ids && !own ? "subagentRoles.override" : "subagentRoles.change") : "subagentRoles.choose")}
									</button>
								</div>
							)}
						</div>
						{editing === role && (
							<div role="group" aria-labelledby={`${id}-${role}`} className="flex min-w-0 flex-col gap-3">
								<SubagentRolePicker role={role} idPrefix={`${id}-${role}`} value={found?.choice ?? null} onChange={setPick} busy={saving} />
								<div className="flex flex-wrap gap-2">
									<button type="button" disabled={!pick || saving} onClick={() => void save(role, pick)} className={ROLE_BUTTON_PRIMARY} data-testid={`subagent-role-${role}-save`}>{t("subagentRoles.save")}</button>
									<button type="button" disabled={saving} onClick={() => close(role)} className={ROLE_BUTTON}>{t("subagentRoles.cancel")}</button>
								</div>
							</div>
						)}
						{failure?.role === role && (
							<p role="alert" className="text-xs text-danger text-pretty" data-testid={`subagent-role-${role}-problem`}>
								{typeof failure.problem === "string" ? failure.problem : <RouteProblemText problem={failure.problem} />}
							</p>
						)}
					</li>
				);
			})}
		</ul>
		</HarnessAccountsContext.Provider>
	);
}
