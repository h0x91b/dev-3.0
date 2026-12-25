import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type BudgetField, BUDGET_FIELDS, budgetOnModel, budgetProblems, type HarnessContextBudget, type HarnessContextBudgets, modelContext, type ModelContext } from "../../../shared/harness-context-budget";
import type { HarnessModelOption } from "../../../shared/harness-conversation";
import { I18nProvider } from "../../i18n";
import { allowedStop, limitRanges, limitStops, mergeLimits, withBudget } from "../context-limits";
import HarnessSettingsChip from "../HarnessSettingsChip";
import type { SaveContextLimits } from "../HarnessContextLimits";

afterEach(cleanup);

const STANDARD: HarnessContextBudget = { target: 160_000, cleanup: 350_000, compact: 400_000, ceiling: 600_000 };
const SHARED: HarnessContextBudget = { target: 100_000, cleanup: 200_000, compact: 300_000, ceiling: 500_000 };
const OWN: HarnessContextBudget = { target: 50_000, cleanup: 90_000, compact: 120_000, ceiling: 200_000 };
const NONE: HarnessContextBudgets = { shared: null, chat: null };
const ASTRA: ModelContext = { standard: STANDARD, most: 872_000, mostFrom: "listed", pi: { off: false, reserve: null } };
const SMALL: ModelContext = { standard: { target: 87_000, cleanup: 190_000, compact: 217_000, ceiling: 272_000 }, most: 272_000, mostFrom: "window", pi: { off: false, reserve: null } };

type Save = ReturnType<typeof vi.fn<SaveContextLimits>>;
interface Setup {
	budgets?: HarnessContextBudgets;
	context?: ModelContext;
	tokens?: number | null;
	running?: boolean;
	onSave?: Save;
}


/** The chip over a host that stores what is saved, as the conversation hook does. */
function Chip({ budgets = NONE, context = ASTRA, tokens = null, running = false, onSave }: Setup) {
	const [stored, setBudgets] = useState(budgets);
	const model = { provider: "openai", id: "gpt-6.3-astra", name: "GPT-6.3 Astra", contextWindow: 600_000, context } as HarnessModelOption;
	return (
		<I18nProvider>
			<HarnessSettingsChip
				account={{ id: "a", label: "Work", status: "ready" }}
				choice={{ accountId: "a", model: { provider: "openai", id: "gpt-6.3-astra" }, thinkingLevel: null }}
				lists={[{ account: { id: "a", label: "Work", signedIn: true }, status: "ready", models: [model] }]}
				limits={null}
				onRoute={vi.fn()}
				onDefaultModel={vi.fn()}
				running={running}
				disabled={false}
				onOpen={vi.fn()}
				onMode={vi.fn()}
				onThinkingLevel={vi.fn()}
				contextBudgets={stored}
				contextTokens={tokens}
				onContextBudget={async (expected, next) => {
					const result = (await onSave?.(expected, next)) ?? { changed: false };
					if (!result.changed) setBudgets(next);
					return result;
				}}
				open={null}
			/>
		</I18nProvider>
	);
}

async function openEditor(setup: Setup = {}) {
	const user = userEvent.setup();
	const onSave: Save = setup.onSave ?? vi.fn<SaveContextLimits>(async () => ({ changed: false }));
	render(<Chip {...setup} onSave={onSave} />);
	await user.click(screen.getByTestId("harness-settings-chip"));
	await user.click(screen.getByTestId("harness-settings-context"));
	/** Moves a slider by whole steps with the arrow keys, as `by` says. */
	const move = async (label: string, by: number) => {
		screen.getByRole("slider", { name: label }).focus();
		await user.keyboard(`{${by > 0 ? "ArrowRight" : "ArrowLeft"}>${Math.abs(by)}/}`);
	};
	return { user, onSave, move };
}

const numbers = () => ["target", "cleanup", "compact", "ceiling"].map((field) => screen.getByTestId(`harness-limit-${field}-value`).textContent);
const apply = () => screen.getByTestId("harness-limits-apply");
const reset = () => screen.getByTestId("harness-limits-reset");
const own = () => screen.getByRole("checkbox", { name: "Only in this chat" });

describe("on Claude with a 1M window", () => {
	const NO_PI = { off: false, reserve: null };
	const OPUS = modelContext(null, "anthropic/claude-opus-5-6", { window: 1_000_000, chatgptAstra: false, pi: NO_PI });
	const FOUR = ["100,000", "550,000", "600,000", "1,000,000"];

	it("resets limits saved for all chats, or for this one, to exactly the four defaults", async () => {
		for (const budgets of [{ shared: SHARED, chat: null }, { shared: null, chat: OWN }]) {
			const { user, onSave } = await openEditor({ budgets, context: OPUS });
			expect(numbers()).not.toEqual(FOUR);
			await user.click(reset());
			expect(onSave).toHaveBeenCalledExactlyOnceWith(budgets, NONE);
			await waitFor(() => expect(numbers()).toEqual(FOUR));
			expect(screen.queryByTestId("harness-limits-acting")).toBeNull();
			cleanup();
		}
	});
});

describe("the Context limits editor", () => {
	it("applies an edit to every chat, and says so before", async () => {
		const { user, onSave, move } = await openEditor();
		await move("Compact at", -4);
		expect(screen.getByTestId("harness-limits-scope")).toHaveTextContent("Applies to all dev3 chats");
		expect(apply()).toHaveTextContent("Apply to all chats");
		await user.click(apply());
		expect(onSave).toHaveBeenCalledExactlyOnceWith(NONE, { shared: { ...STANDARD, compact: 380_000 }, chat: null });
		expect(await screen.findByText("Saved for all chats.")).toBeInTheDocument();
	});

	it("keeps an edit to this chat when the box is ticked, the shared set untouched", async () => {
		const { user, onSave, move } = await openEditor({ budgets: { shared: SHARED, chat: null } });
		await move("Compact at", -4);
		await user.click(own());
		await user.click(apply());
		expect(onSave).toHaveBeenCalledExactlyOnceWith({ shared: SHARED, chat: null }, { shared: SHARED, chat: { ...SHARED, compact: 280_000 } });
	});

	it("goes back to inheriting when the box is cleared: the shared numbers show and this chat's are copied nowhere", async () => {
		const { user, onSave } = await openEditor({ budgets: { shared: SHARED, chat: OWN } });
		expect(numbers()[2]).toBe("120,000");
		await user.click(own());
		expect(numbers()).toEqual(["100,000", "200,000", "300,000", "500,000"]);
		expect(apply()).toHaveTextContent(/^Apply$/);
		await user.click(apply());
		expect(onSave).toHaveBeenCalledExactlyOnceWith({ shared: SHARED, chat: OWN }, { shared: SHARED, chat: null });
		expect(await screen.findByText("This chat uses the shared limits again.")).toBeInTheDocument();
	});

	it.each([
		{ name: "a lost race", save: async () => ({ changed: true }), says: "Not saved: the limits changed in another window" },
		{ name: "a failed save", save: async () => Promise.reject(new Error("disk full")), says: "Couldn't save: disk full" },
	])("keeps the draft after $name", async ({ save, says }) => {
		const { user, move } = await openEditor({ onSave: vi.fn<SaveContextLimits>(save) });
		await move("Compact at", -4);
		await user.click(apply());
		await waitFor(() => expect(screen.getByTestId("harness-limits-said")).toHaveTextContent(says));
		expect(numbers()[2]).toBe("380,000");
	});
});

describe("slider bounds and stored numbers", () => {
	const models = [40_000, 54_000, 60_000, 128_000, 200_000, 272_000, 872_000].flatMap((most) => [null, 5_000, 30_000].map((reserve): ModelContext => ({
		standard: { target: Math.round(most * 0.3), cleanup: Math.round(most * 0.6), compact: Math.round(most * 0.72), ceiling: most }, most, mostFrom: "window", pi: { off: false, reserve },
	})));

	it("saves every reachable position in order, runs it as shown, and replaces a stored number only when it must", () => {
		let seed = 7;
		const random = (below: number) => (seed = (seed * 48_271) % 2_147_483_647) % below;
		for (const stored of [STANDARD, SHARED, OWN]) for (const model of models) {
			const fitted = budgetOnModel(stored, model);
			let moved: Partial<HarnessContextBudget> = {};
			let shown: HarnessContextBudget = fitted;
			for (let step = 0; step < 40; step++) {
				const field = BUDGET_FIELDS[random(4)];
				const stops = limitStops(model.most, [fitted[field], shown[field]]);
				const next = allowedStop(stops, stops[random(stops.length)], limitRanges(shown, model)[field], shown[field]);
				if (next === shown[field]) continue;
				moved = { ...moved, [field]: next };
				const edits = Object.fromEntries(Object.entries(moved).filter(([key, value]) => value !== fitted[key as BudgetField]));
				const draft = mergeLimits(stored, edits, fitted, model);
				if (!draft) {
					// Only a model too small for the lowest limits has no set to save.
					expect(model.most).toBeLessThan(80_000);
					break;
				}
				expect(budgetProblems(draft)).toEqual({});
				shown = budgetOnModel(draft, model);
				expect(shown).toMatchObject(edits);
				for (const other of BUDGET_FIELDS) {
					if (other in edits || draft[other] === stored[other]) continue;
					const kept = { ...draft, [other]: stored[other] };
					const acting = budgetOnModel(kept, model);
					expect(Object.keys(budgetProblems(kept)).length > 0 || Object.keys(edits).some((key) => acting[key as BudgetField] !== edits[key as BudgetField])).toBe(true);
				}
			}
		}
	});
});

describe("withBudget", () => {
	const model = { provider: "openai", id: "m", contextWindow: 600_000, context: SMALL } as HarnessModelOption;
	it("measures against this chat's own limits before the shared ones", () => {
		expect(withBudget(model, { shared: SHARED, chat: OWN })).toMatchObject({ contextWindow: 200_000, limits: { cleanupAt: 90_000, compactAt: 120_000, window: 200_000 } });
	});
});
