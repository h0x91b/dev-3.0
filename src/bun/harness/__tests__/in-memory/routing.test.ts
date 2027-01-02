import { describe, expect, it } from "vitest";
import { scenariosInMemory } from "../fixtures/in-memory";

const output = scenariosInMemory(["foreign-bypass", "account-routing", "account-auto"]);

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
		const { refused, defaults, steps } = output<{ refused: (string | null)[]; defaults: object; steps: { credential: string; model: string }[][] }>("account-routing");
		expect(refused).toEqual(["openai/gpt-6.2-sol is not available on that account", "anthropic/claude-sonnet-5-6 is not available on that account"]);
		// A newer Sonnet on offer moves nobody's default.
		expect(defaults).toEqual({ claude: "claude-opus-5-6", both: "gpt-6.3-astra" });
		expect(steps).toEqual([
			[{ credential: "token-a", model: "gpt-6.3-astra" }],
			[{ credential: "token-b", model: "gpt-6.2-sol" }],
			[{ credential: "sk-ant-oat01-c", model: "claude-opus-5-6" }],
			[{ credential: "token-a", model: "gpt-6.3-astra" }],
			[{ credential: "token-b", model: "gpt-6.3-astra" }],
			[{ credential: "sk-ant-oat01-c", model: "claude-sonnet-5-6" }],
		]);
	});
});

describe("Auto, from a launch to the wire", () => {
	type Launch = [string[] | string, string[]];
	const auto = () => output<{ unread: string; pins: Launch; readings: (string[] | null)[]; lowest: Launch; byAge: Record<"old" | "reset" | "weekFull" | "untracked" | "pinnedUnmeasured", Launch>; burst: Launch; mixed: Launch; spent: Launch; none: Launch; signedInAgain: object; overlap: object; childSaid: unknown[]; removed: string; stored: string[] }>("account-auto");
	const [ONE, TWO] = ["sk-ant-oat01-one claude-opus-5-6", "sk-ant-oat01-two claude-opus-5-6"];

	it("sends a picked account's turn on that account, an API key included, and keeps only a subscription's numbers", () => {
		const { pins, readings, stored } = auto();
		expect(pins).toEqual([["one", "two", "paid"], ["sk-ant-api03-paid claude-opus-5-6", ONE, TWO]]);
		expect(readings).toEqual([["five_hour 80"], ["five_hour 10"], null]);
		// `silent`: this account's ChatGPT sign-in answered too, and named no limits.
		expect(stored).toEqual(["capturedAt", "silent", "windows"]);
	});

	it("starts on the subscription with the most room, whatever the accounts are called", () => {
		expect(auto().lowest).toEqual([["two"], [TWO]]);
	});

	it("starts a subscription on old usage and past a reset, and sends nothing on a week still full or usage never kept, while a pinned account runs", () => {
		const { old, reset, weekFull, untracked, pinnedUnmeasured } = auto().byAge;
		expect(old).toEqual([["two"], [TWO]]);
		expect([[["one"], [ONE]], [["two"], [TWO]]]).toContainEqual(reset);
		// It starts without an account: its chat waits for the first subscription that opens.
		expect(weekFull).toEqual([[null], []]);
		expect(untracked).toEqual([expect.stringMatching(/never measured.*does not guess/), []]);
		expect(pinnedUnmeasured).toEqual([["two"], [TWO]]);
	});

	it("leaves an account its provider refused, and with every one spent sends nothing rather than take the API key", () => {
		expect(auto().spent).toEqual([["one"], [ONE]]);
		expect(auto().none).toEqual([[null], []]);
	});
});

