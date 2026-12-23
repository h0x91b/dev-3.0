import {
	GLOBAL_CLI_SETTING_KEYS,
	GLOBAL_SETTING_FORBIDDEN_PREFIX,
	isGlobalCliSettingKey,
	readGlobalCliSettings,
} from "../../shared/global-cli-settings";
import { parseOnOff } from "../../shared/project-cli-settings";
import { loadSettings } from "../settings";
import { isUserOrCoordinator } from "./project-settings-commands";
import type { Handler } from "./shared";

export const globalSettingsHandlers: Record<string, Handler> = {
	"settings.get": async () => readGlobalCliSettings(await loadSettings()),

	"settings.set": async (params) => {
		const key = String(params.key ?? "");
		if (!isGlobalCliSettingKey(key)) throw new Error(`Unknown setting "${key}". Settable: ${GLOBAL_CLI_SETTING_KEYS.join(", ")}`);
		// The CLI parsed the value already; parse again so a raw socket caller gets the same rules.
		const value = parseOnOff(key, String(params.value ?? ""));
		if (value instanceof Error) throw value;
		if (!await isUserOrCoordinator(params)) {
			throw new Error(
				`${GLOBAL_SETTING_FORBIDDEN_PREFIX}Only the user or a coordinator task can change ${key}. Ask the user to switch it in Settings → Agents, or to run this command from a terminal outside any task.`,
			);
		}
		// Lazy: the settings handlers pull in the whole settings stack.
		const { setGlobalCliSetting } = await import("../rpc-handlers/settings-config");
		return { key, ...await setGlobalCliSetting(key, value) };
	},
};
