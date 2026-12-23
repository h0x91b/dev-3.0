import {
	GLOBAL_CLI_SETTING_KEYS,
	GLOBAL_CLI_SETTINGS,
	GLOBAL_SETTING_FORBIDDEN_PREFIX,
	isGlobalCliSettingKey,
	type GlobalCliSettingKey,
	type GlobalCliSettings,
} from "../../shared/global-cli-settings";
import { CLI_EXIT_CODE_GLOBAL_SETTING_FORBIDDEN } from "../../shared/cli-exit-codes";
import { formatProjectCliSettingValue, parseOnOff } from "../../shared/project-cli-settings";
import type { ParsedArgs } from "../args";
import type { CliContext } from "../context";
import { rejectUnknownFlags } from "../flag-validation";
import { exitError, exitUsage, printTable } from "../output";
import { senderAgentParams } from "../sender-agent";
import { sendRequest } from "../socket-client";
import { exitRequestFailed, withBooleanFlags } from "./spaces";

const GET_USAGE = "Usage: dev3 settings get [<key>] [--json]";
const SET_USAGE = "Usage: dev3 settings set <key> on|off [--json]";
const KEYS_HINT = `Settable: ${GLOBAL_CLI_SETTING_KEYS.join(", ")}. Every other global setting is changed in the app's Settings.`;

function settingKey(raw: string): GlobalCliSettingKey {
	if (!isGlobalCliSettingKey(raw)) exitUsage(`Unknown setting "${raw}". ${KEYS_HINT}`);
	return raw;
}

async function getSettings(args: ParsedArgs, socketPath: string): Promise<void> {
	const [rawKey, ...extra] = args.positional;
	if (extra.length > 0) exitUsage(GET_USAGE);
	const key = rawKey === undefined ? undefined : settingKey(rawKey);
	const resp = await sendRequest(socketPath, "settings.get");
	if (!resp.ok) exitRequestFailed(resp, "Failed to read settings");
	const values = resp.data as GlobalCliSettings;
	if ("json" in args.flags) {
		process.stdout.write(`${JSON.stringify(key ? values[key] : values, null, 2)}\n`);
	} else if (key) {
		process.stdout.write(`${formatProjectCliSettingValue(values[key])}\n`);
	} else {
		printTable(
			["KEY", "VALUE", "MEANING"],
			GLOBAL_CLI_SETTING_KEYS.map((k) => [k, formatProjectCliSettingValue(values[k]), GLOBAL_CLI_SETTINGS[k]]),
		);
	}
}

async function setSetting(args: ParsedArgs, socketPath: string, context: CliContext | null): Promise<void> {
	const [rawKey, rawValue, ...extra] = args.positional;
	if (rawKey === undefined) exitUsage(`${SET_USAGE}\n${KEYS_HINT}`);
	const key = settingKey(rawKey);
	if (rawValue === undefined || extra.length > 0) exitUsage(SET_USAGE);
	const value = parseOnOff(key, rawValue);
	if (value instanceof Error) exitUsage(value.message);

	const params: Record<string, unknown> = { key, value };
	// The app decides who may change it: the user outside any task, or a coordinator.
	if (context?.taskId) Object.assign(params, { sourceTaskId: context.taskId }, senderAgentParams(context));
	const resp = await sendRequest(socketPath, "settings.set", params);
	if (!resp.ok) {
		const error = resp.error ?? "";
		if (error.startsWith(GLOBAL_SETTING_FORBIDDEN_PREFIX)) {
			exitError(error.slice(GLOBAL_SETTING_FORBIDDEN_PREFIX.length), undefined, CLI_EXIT_CODE_GLOBAL_SETTING_FORBIDDEN);
		}
		exitRequestFailed(resp, `Failed to set ${key}`);
	}
	const result = resp.data as { key: GlobalCliSettingKey; previous: boolean; value: boolean };
	if ("json" in args.flags) {
		process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
		return;
	}
	const [before, after] = [formatProjectCliSettingValue(result.previous), formatProjectCliSettingValue(result.value)];
	process.stdout.write(before === after ? `${key} is already ${after}\n` : `${key}: ${before} -> ${after}\n`);
}

export async function handleSettings(subcommand: string | undefined, args: ParsedArgs, socketPath: string, context: CliContext | null = null): Promise<void> {
	args = withBooleanFlags(args, ["json"]);
	rejectUnknownFlags(args, ["json"]);
	switch (subcommand) {
		case undefined:
		case "get":
			return getSettings(args, socketPath);
		case "set":
			return setSetting(args, socketPath, context);
		default:
			exitUsage(`Unknown subcommand: settings ${subcommand}\nAvailable: settings get, settings set`);
	}
}
