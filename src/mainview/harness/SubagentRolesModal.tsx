import { useId, useRef } from "react";
import { createPortal } from "react-dom";
import type { HarnessModelOption } from "../../shared/harness-conversation";
import { useEscapeKey } from "../hooks/useEscapeKey";
import { useT } from "../i18n";
import { OPEN_SETTINGS_SECTION_EVENT, type OpenSettingsSectionDetail } from "../state";
import { useFocusTrap } from "../utils/useFocusTrap";
import { ROLE_BUTTON } from "./role-buttons";
import { SubagentRoleList } from "./SubagentRoleList";

export const SUBAGENT_ROLES_ANCHOR = "harness-subagent-roles";

/** Who does the work of this chat's subagents: its own choices, over the ones every chat shares. */
export function SubagentRolesModal({ projectId, taskId, chatModel, chatModels, onClose }: { projectId: string; taskId: string; chatModel: HarnessModelOption | null; chatModels: readonly HarnessModelOption[] | null; onClose: () => void }) {
	const t = useT();
	const id = useId();
	const trapRef = useFocusTrap<HTMLDivElement>();
	/** A press that starts inside and ends outside clicks the backdrop too: only one that starts there closes. */
	const pressedOutside = useRef(false);
	useEscapeKey(onClose);
	const openShared = () => {
		onClose();
		window.dispatchEvent(new CustomEvent<OpenSettingsSectionDetail>(OPEN_SETTINGS_SECTION_EVENT, { detail: { section: "agents", anchor: SUBAGENT_ROLES_ANCHOR } }));
	};
	return createPortal(
		<div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 glass-scrim px-4" onMouseDown={(event) => (pressedOutside.current = event.target === event.currentTarget)} onClick={(event) => event.target === event.currentTarget && pressedOutside.current && onClose()}>
			<div ref={trapRef} role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} aria-describedby={`${id}-desc`} tabIndex={-1} className="glass-dialog flex max-h-[calc(100dvh-2rem)] w-full max-w-2xl flex-col overflow-hidden rounded-2xl shadow-2xl shadow-black/50 outline-none" data-testid="subagent-roles-modal">
				<div className="shrink-0 px-5 pb-3 pt-5">
					<h2 id={`${id}-title`} className="text-lg font-semibold text-fg">{t("subagentRoles.chatTitle")}</h2>
					<p id={`${id}-desc`} className="mt-1 text-sm text-fg-2 text-pretty">{t("subagentRoles.chatDesc")}</p>
				</div>
				<div className="min-h-0 flex-1 overflow-y-auto px-5 pb-2">
					<SubagentRoleList ids={{ projectId, taskId }} chatModel={chatModel} chatModels={chatModels ?? undefined} />
				</div>
				<div className="flex shrink-0 flex-wrap justify-end gap-2 px-5 py-4">
					<button type="button" onClick={openShared} className={`${ROLE_BUTTON} me-auto`} data-testid="subagent-roles-shared">{t("subagentRoles.openShared")}</button>
					<button type="button" onClick={onClose} className={ROLE_BUTTON}>{t("subagentRoles.done")}</button>
				</div>
			</div>
		</div>,
		document.body,
	);
}
