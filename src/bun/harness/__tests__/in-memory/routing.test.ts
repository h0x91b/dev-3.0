import { describe, expect, it } from "vitest";
import { scenariosInMemory } from "../fixtures/in-memory";

const output = scenariosInMemory(["foreign-bypass", "account-routing", "account-auto", "bedrock-profile-sign-in"]);

describe("permissions on someone else's code", () => {
	it("runs bypass only where a launch or the person put it, through a restart, and never on an old chat's hidden one", () => {
		const result = output<Record<string, unknown>>("foreign-bypass");
		const asked = { mode: "dev3-ask-changes", asked: true, ran: 0 };
		const free = { mode: "dev3-never-ask", asked: false, ran: 1 };
		expect(result).toEqual({
			// A chat from before the mark: Never ask stored, Ask enforced, also after a restart.
			old: asked,
			oldRestarted: asked,
			// Another model picked by hand does not turn it on.
			oldOtherModel: asked,
			launched: free,
			launchedRestarted: free,
			// Off, on, and off again by hand, each kept over a restart.
			switchedToAsk: asked,
			switchedToAskRestarted: asked,
			switchedToBypass: free,
			switchedToBypassRestarted: free,
			neighbour: asked,
			ordinary: free,
			ordinaryAsk: asked,
			// Switched while a card waits: that batch stays the person's to answer, the next one runs freely.
			pending: { stillAsked: true, ranBeforeAnswer: 0, ranAfterDeny: 0, next: free },
			// The rest of the foreign-code rules do not read the mode.
			guards: { evilLoaded: false, branchInstructions: false, foreignTurns: true },
			strayErrors: [],
		});
	});
});

describe("a model picked together with its account", () => {
	it("sends each next message on the picked account's own credential and model, never the one under way", () => {
		const { refused, steps } = output<{ refused: string | null; steps: { credential: string; model: string }[][] }>("account-routing");
		expect(refused).toBe("openai/gpt-6.2-sol is not available on that account");
		expect(steps).toEqual([
			[{ credential: "token-a", model: "gpt-6.3-astra" }],
			[{ credential: "token-b", model: "gpt-6.2-sol" }],
			[{ credential: "sk-ant-oat01-c", model: "claude-opus-5-6" }],
			[{ credential: "token-a", model: "gpt-6.3-astra" }],
			[{ credential: "token-b", model: "gpt-6.3-astra" }],
		]);
	});
});

describe("Auto, from a launch to the wire", () => {
	type Launch = [string[] | string, string[]];
	const auto = () => output<{ unread: string; pins: Launch; readings: (string[] | null)[]; lowest: Launch; unreliable: Record<"old" | "reset" | "untracked" | "pinnedUnmeasured", Launch>; burst: Launch; mixed: Launch; spent: Launch; none: Launch; signedInAgain: object; overlap: object; childSaid: unknown[]; removed: string; stored: string[] }>("account-auto");
	const [ONE, TWO] = ["sk-ant-oat01-one claude-opus-5-6", "sk-ant-oat01-two claude-opus-5-6"];

	it("guesses nothing while no compatible subscription has a reading", () => {
		expect(auto().unread).toMatch(/no recent usage/);
	});

	it("sends a picked account's turn on that account, an API key included, and keeps only a subscription's numbers", () => {
		const { pins, readings, stored } = auto();
		expect(pins).toEqual([["one", "two", "paid"], ["sk-ant-api03-paid claude-opus-5-6", ONE, TWO]]);
		expect(readings).toEqual([["five_hour 80"], ["five_hour 10"], null]);
		expect(stored).toEqual(["capturedAt", "windows"]);
	});

	it("starts on the subscription with the most room, whatever the accounts are called", () => {
		expect(auto().lowest).toEqual([["two"], [TWO]]);
	});

	it("sends nothing on usage that is old, reset since or not kept, while a pinned account still runs", () => {
		const { old, reset, untracked, pinnedUnmeasured } = auto().unreliable;
		for (const refused of [old, reset, untracked]) expect(refused).toEqual([expect.stringMatching(/no recent usage.*does not guess/), []]);
		expect(pinnedUnmeasured).toEqual([["two"], [TWO]]);
	});

	it("spreads variants that start together", () => {
		expect(auto().burst).toEqual([["two", "one", "two"], [ONE, TWO, TWO]]);
	});

	it("runs a GPT model on the ChatGPT sign-in of an account that also holds a Claude one", () => {
		expect(auto().mixed).toEqual([["one"], ["chatgpt-one gpt-6.3-astra"]]);
	});

	it("hears of a spent account from a subagent's turn too", () => {
		expect(auto().childSaid).toEqual([["anthropic", true]]);
	});

	it("leaves an account its provider refused, and refuses the launch rather than take the API key", () => {
		expect(auto().spent).toEqual([["one"], [ONE]]);
		expect(auto().none).toEqual([expect.stringMatching(/at its limit until/), []]);
	});

	it("keeps a refusal over the late answer to an older request, until a newer request is answered", () => {
		expect(auto().overlap).toEqual({ afterLateAnswer: { refused: true, used: 100 }, afterNewAnswer: { refused: false, used: 30 } });
	});

	it("drops the readings of changed sign-ins, and refuses a launch on a removed account", () => {
		expect(auto().signedInAgain).toEqual({});
		expect(auto().removed).toMatch(/was removed/);
	});
});

describe("dev3 harness Bedrock AWS profile sign-in", () => {
	interface BedrockOut {
		offered: boolean;
		bearerPromptKind: string | null;
		methodPromptKind: string | null;
		methodOptions: string[];
		profilePromptKind: string | null;
		phase: string;
		error: string | null;
		stored: unknown;
		workerEnv: Record<string, string> | null;
		label: string | null;
	}

	it("shows dev3's profile form only for the runtime's AWS profile step", () => {
		const out = output<BedrockOut>("bedrock-profile-sign-in");
		expect(out.offered).toBe(true);
		expect(out.methodOptions).toContain("aws-profile");
		expect(out.methodPromptKind).toBeNull();
		expect(out.bearerPromptKind).toBeNull();
		expect(out.profilePromptKind).toBe("aws-profile");
	});

	it("stores the profile with its region and file, drops anything else, and hands the file to the worker", () => {
		const out = output<BedrockOut>("bedrock-profile-sign-in");
		expect(out.error).toBeNull();
		expect(out.phase).toBe("succeeded");
		expect(out.stored).toEqual({ type: "api_key", env: { AWS_PROFILE: "contract-profile", AWS_REGION: "us-west-2", AWS_CONFIG_FILE: "/fake/contract/aws-config" } });
		expect(out.workerEnv).toEqual({ AWS_CONFIG_FILE: "/fake/contract/aws-config" });
		expect(out.label).toBe("Amazon Bedrock · contract-profile");
	});
});
