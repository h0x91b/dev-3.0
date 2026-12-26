import { BEDROCK_GEOS } from "../../shared/llm-provider";
import type { BedrockGeo } from "../../shared/types";
import { useT } from "../i18n";
import { bedrockGeoLabel } from "../utils/bedrock-geo";
import Select from "./Select";

/** Where Bedrock runs the model of a launch. A geography known to lack the model says so and stays selectable. */
export default function BedrockGeoField({ id, value, serves, onChange }: {
	id: string;
	value: BedrockGeo;
	serves: (geo: BedrockGeo) => boolean;
	onChange: (geo: BedrockGeo) => void;
}) {
	const t = useT();
	return (
		<div className="flex items-center gap-2">
			<label htmlFor={id} className="text-xs text-fg-3 shrink-0">{t("launch.modelRegion")}</label>
			<div className="w-36">
				<Select
					id={id}
					value={value}
					options={BEDROCK_GEOS.map((geo) => ({ value: geo, label: bedrockGeoLabel(geo) }))}
					growList
					renderOption={(option, where) => (
						<span className="flex items-baseline gap-1.5 min-w-0">
							<span>{option.label}</span>
							{where === "trigger" || serves(option.value as BedrockGeo) ? null : <span className="text-warning-strong text-micro shrink-0">{t("launch.modelRegionLacks")}</span>}
						</span>
					)}
					onChange={(geo) => onChange(geo as BedrockGeo)}
				/>
			</div>
		</div>
	);
}
