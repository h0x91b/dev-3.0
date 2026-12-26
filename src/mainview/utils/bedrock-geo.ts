import type { AgentConfiguration, BedrockGeo } from "../../shared/types";
import { translate, type TranslationKey } from "../i18n";

const LABEL_KEYS: Record<BedrockGeo, TranslationKey> = {
	global: "bedrockGeo.global",
	us: "bedrockGeo.us",
	eu: "bedrockGeo.eu",
	jp: "bedrockGeo.jp",
	au: "bedrockGeo.au",
	ca: "bedrockGeo.ca",
};

/** What the user reads for a Bedrock geography. */
export function bedrockGeoLabel(geo: string | null): string {
	if (geo === null) return translate("bedrockGeo.none");
	return geo in LABEL_KEYS ? translate(LABEL_KEYS[geo as BedrockGeo]) : geo.toUpperCase();
}

/** A preset's name, with the model region its launch picked. */
export function configNameWithGeo(config: Pick<AgentConfiguration, "name" | "bedrockGeo">): string {
	return config.bedrockGeo ? `${config.name} · ${bedrockGeoLabel(config.bedrockGeo)}` : config.name;
}
