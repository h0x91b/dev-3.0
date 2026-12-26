import { expect, it } from "vitest";
import catalog from "../../../node_modules/@earendil-works/pi-ai/dist/providers/data/amazon-bedrock.json";
import { BEDROCK_GEOS, bedrockModelServedInGeo, mapModelForProvider } from "../../shared/llm-provider";
import { DEFAULT_AGENTS } from "../../shared/types";
import { BEDROCK_FLOOR_MODELS } from "../harness/bedrock-catalog";

it("says of every Claude and region what dev3 Agent's own model list says", () => {
	const listed = new Set([...Object.values(catalog["bedrock-converse-stream"]).map(({ id }) => id), ...BEDROCK_FLOOR_MODELS.map(({ id }) => id)]);
	const models = [...new Set(DEFAULT_AGENTS.find(({ id }) => id === "builtin-claude")?.configurations.flatMap(({ model }) => model ?? []))];
	const wrong = models.flatMap((model) => {
		const id = (geo: (typeof BEDROCK_GEOS)[number]) => (mapModelForProvider(model, "bedrock", geo) ?? "").replace("[1m]", "");
		// A model newer than the list says nothing about regions.
		if (!listed.has(id("global"))) return [];
		return BEDROCK_GEOS.filter((geo) => bedrockModelServedInGeo("bedrock", model, geo) !== listed.has(id(geo))).map((geo) => `${geo} ${model}`);
	});
	expect(models.length).toBeGreaterThan(5);
	expect(wrong).toEqual([]);
});
