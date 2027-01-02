import { useT } from "../i18n";
import { isAutoOption, type ProviderOption } from "./provider-settings";

/** What keeps a provider's setting from starting a task: its account is gone, or Auto has API keys alone. */
export default function ProviderSettingNote({ chosen, keysOnly, className = "" }: { chosen: ProviderOption | null; keysOnly: boolean; className?: string }) {
	const t = useT();
	const text = !chosen ? t("harnessAccounts.chosenGone") : keysOnly && isAutoOption(chosen) ? t("harnessAccounts.keysOnly") : null;
	return text && <p className={`text-warning-strong text-xs text-pretty ${className}`} data-testid="harness-provider-note">{text}</p>;
}
