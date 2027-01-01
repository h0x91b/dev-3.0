import { useCallback, useRef } from "react";
import type { GlobalSettings } from "../../../shared/types";
import type { ClaudeFolderSwitchImpact } from "../../../shared/claude-folder-notice";
import type { TFunction } from "../../i18n";
import { usesProjectClaudeConfigDir, withProjectClaudeConfigDir } from "../../../shared/agent-env-defaults";
import { EnvVarsEditor } from "../project-settings/EnvVarsEditor";
import HelpSpot from "../HelpSpot";
import SettingsEntry from "./SettingsEntry";
import SettingsSection from "./SettingsSection";
import SettingsToggle from "./SettingsToggle";
import { api } from "../../rpc";
import { confirm } from "../../confirm";

/** Settings → Agents: what dev3 Agent and the terminal agents share. */
export default function SharedAgentSettingsSection({
	t,
	globalSettings,
	onRateLimitTrackingToggle,
	onCodexChatWithPermissionHooksToggle,
	onChange,
}: {
	t: TFunction;
	globalSettings: GlobalSettings;
	onRateLimitTrackingToggle: (enabled: boolean) => void;
	onCodexChatWithPermissionHooksToggle: (enabled: boolean) => void;
	onChange: (env: Record<string, string> | undefined) => void;
}) {
	// Saved on blur, like the other free-text settings: one write per edit, not per keystroke.
	// The draft is the last VALID parse, so text with an invalid line is never saved.
	const draft = useRef<Record<string, string> | undefined>(undefined);
	const hasError = useRef(false);
	// The last value sent up: a switch click right after a text edit must build on it,
	// not on props that have not caught up with that save yet.
	const saved = useRef(globalSettings.agentEnvDefaults);
	saved.current = globalSettings.agentEnvDefaults;
	const handleErrorChange = useCallback((error: boolean) => {
		hasError.current = error;
	}, []);
	function commit() {
		if (!draft.current || hasError.current) return;
		const next = Object.keys(draft.current).length > 0 ? draft.current : undefined;
		draft.current = undefined;
		if (JSON.stringify(next) === JSON.stringify(saved.current)) return;
		saved.current = next;
		onChange(next);
	}
	const projectFolder = usesProjectClaudeConfigDir(globalSettings.agentEnvDefaults);
	async function toggleProjectFolder() {
		const enabled = !projectFolder;
		if (!(await confirmFolderSwitch(enabled))) return;
		const next = withProjectClaudeConfigDir(saved.current, enabled);
		saved.current = next;
		onChange(next);
	}

	// Tasks already running or waiting keep their folder until restarted, then cannot resume.
	async function confirmFolderSwitch(enabled: boolean): Promise<boolean> {
		let impact: ClaudeFolderSwitchImpact;
		try {
			impact = await api.request.claudeFolderSwitchImpact({ enabled });
		} catch (err) {
			console.warn("[SharedAgentSettingsSection] claudeFolderSwitchImpact failed:", err);
			return true;
		}
		if (impact.taskCount === 0) return true;
		return confirm({
			title: t("settings.projectClaudeFolderConfirmTitle"),
			message: t.plural("settings.projectClaudeFolderConfirmMessage", impact.taskCount, { projects: impact.projectNames.join(", ") }),
			confirmLabel: t(enabled ? "settings.projectClaudeFolderConfirmOn" : "settings.projectClaudeFolderConfirmOff"),
		});
	}

	const tracking = globalSettings.agentRateLimitTracking !== false;
	const codexChatWithHooks = globalSettings.codexChatWithPermissionHooks === true;
	return (
		<SettingsSection prominent title={t("settings.sharedByAgents")} description={t("settings.sharedByAgentsDesc")}>
			<SettingsEntry anchor="rate-limit-tracking">
				<div className="mb-2 flex items-center gap-1.5">
					<p className="text-fg text-sm font-semibold">{t("settings.rateLimitTracking")}</p>
					<HelpSpot topicId="settings.rate-limits" />
				</div>
				<p className="text-fg-3 text-sm mb-3">{t("settings.rateLimitTrackingDesc")}</p>
				<SettingsToggle
					checked={tracking}
					ariaLabel={t("settings.rateLimitTracking")}
					onLabel={t("settings.on")}
					offLabel={t("settings.off")}
					onToggle={() => onRateLimitTrackingToggle(!tracking)}
				/>
			</SettingsEntry>
			<SettingsEntry anchor="codex-chat-with-permission-hooks">
				<p className="text-fg text-sm font-semibold mb-2">{t("settings.codexChatWithPermissionHooks")}</p>
				<p className="text-fg-3 text-sm mb-3">{t("settings.codexChatWithPermissionHooksDesc")}</p>
				<SettingsToggle
					checked={codexChatWithHooks}
					ariaLabel={t("settings.codexChatWithPermissionHooks")}
					onLabel={t("settings.on")}
					offLabel={t("settings.off")}
					onToggle={() => onCodexChatWithPermissionHooksToggle(!codexChatWithHooks)}
				/>
			</SettingsEntry>
			<SettingsEntry anchor="project-claude-folder">
				<p className="text-fg text-sm font-semibold mb-2">{t("settings.projectClaudeFolder")}</p>
				<p className="text-fg-3 text-sm mb-3">{t("settings.projectClaudeFolderDesc")}</p>
				<SettingsToggle
					checked={projectFolder}
					ariaLabel={t("settings.projectClaudeFolder")}
					onLabel={t("settings.on")}
					offLabel={t("settings.off")}
					onToggle={() => void toggleProjectFolder()}
				/>
			</SettingsEntry>
			<SettingsEntry anchor="agent-env-defaults">
				<p className="text-fg text-sm font-semibold mb-2">{t("settings.agentEnvDefaults")}</p>
				<div onBlur={commit}>
					<EnvVarsEditor
						env={globalSettings.agentEnvDefaults}
						storageScope="defaults"
						onErrorChange={handleErrorChange}
						onChange={(env) => {
							draft.current = env;
						}}
					/>
				</div>
			</SettingsEntry>
		</SettingsSection>
	);
}
