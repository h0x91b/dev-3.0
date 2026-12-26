import { useT } from "../i18n";
import { bedrockGeoLabel } from "../utils/bedrock-geo";
import Select from "./Select";

const NO_REGION = "none";

/** Where Bedrock runs the model of a launch. A geography known to lack the model says so and stays selectable. */
export default function BedrockGeoField<G extends string | null>({ id, value, geos, serves, onChange }: {
	id: string;
	value: G;
	geos: readonly G[];
	serves?: (geo: G) => boolean;
	onChange: (geo: G) => void;
}) {
	const t = useT();
	return (
		<div className="flex items-center gap-2">
			<label htmlFor={id} className="text-xs text-fg-3 shrink-0">{t("launch.modelRegion")}</label>
			<div className="w-36">
				<Select
					id={id}
					value={value ?? NO_REGION}
					options={geos.map((geo) => ({ value: geo ?? NO_REGION, label: bedrockGeoLabel(geo) }))}
					growList
					renderOption={(option, where) => {
						const geo = geos.find((known) => (known ?? NO_REGION) === option.value);
						return (
							<span className="flex items-baseline gap-1.5 min-w-0">
								<span>{option.label}</span>
								{where === "trigger" || geo === undefined || !serves || serves(geo) ? null : <span className="text-warning-strong text-micro shrink-0">{t("launch.modelRegionLacks")}</span>}
							</span>
						);
					}}
					onChange={(picked) => {
						const geo = geos.find((known) => (known ?? NO_REGION) === picked);
						if (geo !== undefined) onChange(geo);
					}}
				/>
			</div>
		</div>
	);
}
