import { type HarnessThinkingLevel, isHarnessThinkingLevel } from "../../shared/harness-conversation";
import Select from "../components/Select";
import { useT } from "../i18n";
import { effortLabelKey } from "./effort-labels";
import type { ModelRoute } from "./model-routes";

interface EffortSelectProps {
	id: string;
	levels: HarnessThinkingLevel[];
	value: HarnessThinkingLevel | null | undefined;
	routes: ModelRoute[];
	onChange: (level: HarnessThinkingLevel | null) => void;
	triggerClassName?: string;
}

/** Auto can change accounts at launch. Only name a level every possible account agrees on. */
export function EffortSelect({ id, levels, value, routes, onChange, triggerClassName }: EffortSelectProps) {
	const t = useT();
	const fallback = routes[0]?.option.defaultEffort;
	const label = fallback && routes.every(({ option }) => !option.unconfirmed && option.defaultEffort === fallback)
		? t("harness.effortDefaultIs", { level: t(effortLabelKey(fallback)) })
		: t("harness.effortDefault");
	return (
		<Select
			id={id}
			ariaLabel={t("harness.effort")}
			value={value && levels.includes(value) ? value : "default"}
			options={[{ value: "default", label }, ...levels.map((level) => ({ value: level, label: t(effortLabelKey(level)) }))]}
			onChange={(next) => onChange(isHarnessThinkingLevel(next) ? next : null)}
			triggerClassName={triggerClassName}
			blockOptions
			renderOption={(option) => <span className="whitespace-normal break-words">{option.label}</span>}
		/>
	);
}
