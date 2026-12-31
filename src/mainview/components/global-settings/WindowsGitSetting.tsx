import type { GlobalSettings } from "../../../shared/types";
import type { TFunction } from "../../i18n";
import SettingsRadioCards from "./SettingsRadioCards";

export type WindowsGitChoice = NonNullable<GlobalSettings["windowsGit"]>;

/** Which Git the host runs; `source` is null when the chosen one cannot run. */
export interface WindowsGitStatus {
	source: "system" | "builtin" | null;
	path: string | null;
}

const CHOICES = [
	{ value: "auto", title: "settings.windowsGitAuto", description: "settings.windowsGitAutoDesc" },
	{ value: "builtin", title: "settings.windowsGitBuiltin", description: "settings.windowsGitBuiltinDesc" },
	{ value: "system", title: "settings.windowsGitSystem", description: "settings.windowsGitSystemDesc" },
] as const;

const PROBLEM_KEYS = {
	auto: "settings.windowsGitNone",
	builtin: "settings.windowsGitBuiltinBroken",
	system: "settings.windowsGitSystemBroken",
} as const;

export default function WindowsGitSetting({
	t,
	choice,
	status,
	onChange,
}: {
	t: TFunction;
	choice: WindowsGitChoice;
	status: WindowsGitStatus;
	onChange: (choice: WindowsGitChoice) => void;
}) {
	return (
		<div>
			<SettingsRadioCards
				title={t("settings.windowsGit")}
				description={t("settings.windowsGitDesc")}
				testId="windows-git"
				selected={choice}
				onChange={onChange}
				options={CHOICES.map(({ value, title, description }) => ({ value, title: t(title), description: t(description) }))}
			/>
			<div role="status" className="text-sm mt-3">
				{status.source ? (
					<p className="text-fg-3">
						{t(status.source === "builtin" ? "settings.windowsGitUsedBuiltin" : "settings.windowsGitUsedSystem")}
						{status.path ? (
							// A per-user install carries the account name; streamer mode blurs only that.
							<span className={`block font-mono text-xs mt-1 break-all ${/[\\/]users[\\/]/i.test(status.path) ? "streamer-private" : ""}`}>{status.path}</span>
						) : null}
					</p>
				) : (
					<p className="text-danger">{t(PROBLEM_KEYS[choice])}</p>
				)}
			</div>
		</div>
	);
}
