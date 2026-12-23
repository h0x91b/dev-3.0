import type { GlobalSettings } from "./types/global-settings";

/**
 * The app-wide switches `dev3 settings get|set` reaches. Kept to display choices: the other
 * global settings include telemetry and approvals, which an agent must not reach through the CLI.
 */
export const GLOBAL_CLI_SETTINGS = {
	statusLineHideUsage: "Hide everything dev3 adds to Claude's statusline. Usage is still tracked.",
	statusLineShowAccount: "Start dev3's statusline segment with the Claude account.",
} as const satisfies Partial<Record<keyof GlobalSettings, string>>;

export type GlobalCliSettingKey = keyof typeof GLOBAL_CLI_SETTINGS;
export type GlobalCliSettings = Record<GlobalCliSettingKey, boolean>;

export const GLOBAL_CLI_SETTING_KEYS = Object.keys(GLOBAL_CLI_SETTINGS) as GlobalCliSettingKey[];

/** Error prefix that makes the CLI exit with `CLI_EXIT_CODE_GLOBAL_SETTING_FORBIDDEN`. */
export const GLOBAL_SETTING_FORBIDDEN_PREFIX = "global-setting-forbidden: ";

export function isGlobalCliSettingKey(key: string): key is GlobalCliSettingKey {
	return Object.prototype.hasOwnProperty.call(GLOBAL_CLI_SETTINGS, key);
}

export function readGlobalCliSettings(settings: GlobalSettings): GlobalCliSettings {
	return {
		statusLineHideUsage: settings.statusLineHideUsage === true,
		statusLineShowAccount: settings.statusLineShowAccount === true,
	};
}
