import { beforeAll, describe, expect, it } from "vitest";
import { IN_MEMORY_LIMIT_MS, runScenarioInMemory } from "../fixtures/in-memory";

let observed: unknown;
beforeAll(async () => {
	// A rejected subscription renews its token at an address pi has built in.
	observed = await runScenarioInMemory("claude-default", ["platform.claude.com"]);
}, IN_MEMORY_LIMIT_MS);

describe("a direct Claude account with no model picked", () => {
	type Sent = { shown: string[]; outcome: string; sent: string[]; bearer: boolean[] };
	type Out = {
		cases: Record<string, Sent>;
		begun: Sent[];
		fresh: Sent;
		keptNew: Sent;
		heldFable: Sent;
		unnamedSent: string[];
		noMetadata: Sent & { asked: number };
		mixed: Record<string, string[]>;
		refused404: Sent;
		refused403: Sent;
	};
	const out = () => observed as Out;
	const FABLE = "claude-fable-5-2";
	const OPUS56 = "claude-opus-5-6";
	const OPUS55 = "claude-opus-5-5";
	const ran = (model: string, bearer = false): Sent => ({ shown: [`anthropic/${model}`], outcome: "settled", sent: [model], bearer: [bearer] });

	it("sends Opus 5.6 where the account's list has it, on a key and on a subscription, and shows that model", () => {
		expect(out().cases).toMatchObject({ key: ran(OPUS56), oauth: ran(OPUS56, true) });
	});

	it("sends Opus 5.5 where the list lacks 5.6 or says nothing: denied, late, empty, malformed", () => {
		const { cases } = out();
		for (const name of ["without56", "denied", "timeout", "empty", "malformed"]) expect({ [name]: cases[name] }).toEqual({ [name]: ran(OPUS55) });
		for (const name of ["oauthWithout56", "unauthorized"]) expect({ [name]: cases[name] }).toEqual({ [name]: ran(OPUS55, true) });
		expect(out().noMetadata).toEqual({ ...ran(OPUS55), asked: 0 });
		expect(out().unnamedSent).toEqual([OPUS55]);
	});

	it("sends nothing where the account lists neither Opus, until a model is picked", () => {
		const { neither, neitherPicked } = out().cases;
		expect(neither).toEqual({ shown: [], outcome: "HarnessModelChoiceError", sent: [], bearer: [] });
		expect(neitherPicked).toEqual({ ...ran(FABLE), shown: [] });
	});

	it("sends Fable only when it was picked, is the account's startup model, or already ran the chat", () => {
		const { cases, heldFable } = out();
		expect(cases.picked.sent).toEqual([FABLE]);
		expect(cases.startup).toEqual(ran(FABLE));
		expect(heldFable.sent).toEqual([FABLE]);
	});

	it("keeps a chat's model across restarts and list changes, and gives a new chat the new default", () => {
		const { begun, fresh, keptNew } = out();
		expect(begun.map((turn) => turn.sent)).toEqual([[OPUS55], [OPUS55]]);
		expect(fresh).toEqual(ran(OPUS56));
		expect(keptNew.sent).toEqual([OPUS56]);
	});

	it("sends a refused generation once and to no other model", () => {
		for (const refused of [out().refused404, out().refused403]) expect(refused).toMatchObject({ outcome: "error", sent: [OPUS56] });
	});

	it("keeps the default of an account that also holds another sign-in", () => {
		const { openai, bedrock, bedrockBeside } = out().mixed;
		expect(openai[0]).toMatch(/^openai\//);
		expect(bedrock[0]).toMatch(/^amazon-bedrock\//);
		expect(bedrockBeside).toEqual(bedrock);
	});
});
