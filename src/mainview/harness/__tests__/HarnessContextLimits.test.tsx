import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type BudgetField, BUDGET_FIELDS, budgetOnModel, budgetProblems, type HarnessContextBudget, type HarnessContextBudgets, modelContext, type ModelContext } from "../../../shared/harness-context-budget";
import type { HarnessModelOption } from "../../../shared/harness-conversation";
import { I18nProvider } from "../../i18n";
import { allowedStop, limitRanges, limitStops, mergeLimits, withBudget } from "../context-limits";
import { overlayKit } from "../../ui-kit/usePopover";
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

let setStored: (budgets: HarnessContextBudgets) => void = () => {};

/** The chip over a host that stores what is saved, as the conversation hook does. */
function Chip({ budgets = NONE, context = ASTRA, tokens = null, running = false, onSave }: Setup) {
	const [stored, setBudgets] = useState(budgets);
	setStored = setBudgets;
	const model = { provider: "openai", id: "gpt-6.3-astra", name: "GPT-6.3 Astra", contextWindow: 600_000, context } as HarnessModelOption;
	return (
		<I18nProvider>
			<HarnessSettingsChip
				account={{ id: "a", label: "Work", email: null, status: "ready" }}
				choice={{ accountId: "a", model: { provider: "openai", id: "gpt-6.3-astra" }, thinkingLevel: null }}
				lists={[{ account: { id: "a", label: "Work", email: null, signedIn: true }, status: "ready", models: [model] }]}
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

describe("the Context limits row", () => {
	it.each([
		{ name: "the model's default", budgets: NONE, context: ASTRA, text: "compacts at 400k" },
		{ name: "the shared limits", budgets: { shared: SHARED, chat: null }, context: ASTRA, text: "compacts at 300k" },
		{ name: "this chat's own", budgets: { shared: SHARED, chat: OWN }, context: ASTRA, text: "this chat: compacts at 120k" },
		{ name: "pi's switched-off compaction", budgets: NONE, context: { ...ASTRA, pi: { off: true, reserve: null } }, text: "compaction off" },
	])("names $name", async ({ budgets, context, text }) => {
		render(<Chip budgets={budgets} context={context} />);
		await userEvent.click(screen.getByTestId("harness-settings-chip"));
		expect(screen.getByTestId("harness-settings-context")).toHaveTextContent(`Context limits${text}`);
	});

	it("returns focus to itself after Escape in the editor, with the panel still open", async () => {
		const { user } = await openEditor();
		await waitFor(() => expect(screen.getByTestId("harness-settings-back")).toHaveFocus());
		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.getByTestId("harness-settings-context")).toHaveFocus());
		expect(screen.getByTestId("harness-settings-chip")).toHaveAttribute("aria-expanded", "true");
	});
});

describe("on Claude with a 1M window", () => {
	const NO_PI = { off: false, reserve: null };
	const OPUS = modelContext(null, "anthropic/claude-opus-5-6", { window: 1_000_000, chatgptAstra: false, pi: NO_PI });
	const HAIKU = modelContext(null, "anthropic/claude-haiku-4-5", { window: 200_000, chatgptAstra: false, pi: NO_PI });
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

	it("says the numbers come from the account's saved percents after a reset, with the way there, and only then", async () => {
		const opened = vi.fn();
		window.addEventListener("dev3:openSettingsSection", opened);
		const context = modelContext({ soft: 0.7, hard: 0.9 }, "anthropic/claude-opus-5-6", { window: 1_000_000, chatgptAstra: false, pi: NO_PI });
		const { user } = await openEditor({ budgets: { shared: SHARED, chat: null }, context });
		expect(screen.queryByTestId("harness-limits-saved")).toBeNull();
		await user.click(reset());
		expect(await screen.findByTestId("harness-limits-saved")).toHaveTextContent("From this account's settings. Open Settings → Accounts");
		expect(numbers()).toEqual(["350,000", "700,000", "900,000", "1,000,000"]);
		await user.click(screen.getByRole("button", { name: "Open Settings → Accounts" }));
		expect((opened.mock.calls[0][0] as CustomEvent).detail).toEqual({ section: "accounts" });
		window.removeEventListener("dev3:openSettingsSection", opened);
		cleanup();
		await openEditor({ context: OPUS });
		expect(screen.queryByTestId("harness-limits-saved")).toBeNull();
	});

	it("follows a model switch while nothing is saved, and keeps saved limits through one", async () => {
		const { rerender } = render(<Chip context={HAIKU} />);
		await userEvent.click(screen.getByTestId("harness-settings-chip"));
		await userEvent.click(screen.getByTestId("harness-settings-context"));
		expect(numbers()).toEqual(["80,000", "160,000", "183,616", "200,000"]);
		rerender(<Chip context={OPUS} />);
		expect(numbers()).toEqual(FOUR);
		setStored({ shared: SHARED, chat: null });
		await waitFor(() => expect(numbers()).toEqual(["100,000", "200,000", "300,000", "500,000"]));
	});
});

describe("the Context limits editor", () => {
	it("starts from the model's own numbers with nothing to apply or reset", async () => {
		const { user, onSave } = await openEditor();
		expect(numbers()).toEqual(["160,000", "350,000", "400,000", "600,000"]);
		await user.click(apply());
		await user.click(reset());
		expect(onSave).not.toHaveBeenCalled();
	});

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

	it("drops what was moved for this chat when the box is cleared", async () => {
		const { user, move } = await openEditor({ budgets: { shared: SHARED, chat: OWN } });
		await move("Compact at", -2);
		expect(numbers()[2]).toBe("110,000");
		await user.click(own());
		expect(numbers()[2]).toBe("300,000");
	});

	it("resets this chat to the shared limits, then every chat to the model's own", async () => {
		const { user, onSave } = await openEditor({ budgets: { shared: SHARED, chat: OWN } });
		expect(reset()).toHaveTextContent("Use shared limits");
		await user.click(reset());
		expect(onSave).toHaveBeenLastCalledWith({ shared: SHARED, chat: OWN }, { shared: SHARED, chat: null });
		await waitFor(() => expect(reset()).toHaveTextContent("Reset to defaults"));
		await user.click(reset());
		expect(onSave).toHaveBeenLastCalledWith({ shared: SHARED, chat: null }, NONE);
		await waitFor(() => expect(numbers()).toEqual(["160,000", "350,000", "400,000", "600,000"]));
	});

	it("moves one slider in steps of 5,000 with every key, and halts below its neighbour", async () => {
		const { user } = await openEditor();
		const slider = screen.getByRole("slider", { name: "Compact at" });
		slider.focus();
		await user.keyboard("{ArrowRight}");
		expect(slider).toHaveAttribute("aria-valuetext", "405,000 tokens");
		await user.keyboard("{ArrowDown}{ArrowDown}");
		expect(numbers()[2]).toBe("395,000");
		expect(slider).toHaveFocus();
		await user.keyboard("{PageUp}");
		expect(numbers()[2]).toBe("445,000");
		await user.keyboard("{Home}{ArrowLeft}");
		expect(numbers()[2]).toBe("355,000");
		await user.keyboard("{End}{ArrowRight}");
		expect(numbers()[2]).toBe("580,000");
	});

	it("does not move the panel under a drag, only after it", async () => {
		await openEditor();
		const slider = screen.getByRole("slider", { name: "Compact at" });
		const place = vi.spyOn(overlayKit(), "scheduleReposition");
		fireEvent.pointerDown(slider);
		fireEvent.change(slider, { target: { value: "90" } });
		expect(numbers()[2]).toBe("450,000");
		expect(place).not.toHaveBeenCalled();
		fireEvent.pointerUp(slider);
		expect(place).toHaveBeenCalled();
		place.mockRestore();
	});

	it("goes back on Escape after a click that focuses no button, as in WebKit", async () => {
		const { user } = await openEditor();
		screen.getByTestId("harness-context-limits").parentElement?.focus();
		await user.keyboard("{Escape}");
		expect(screen.queryByTestId("harness-context-limits")).toBeNull();
		expect(screen.getByTestId("harness-settings-chip")).toHaveAttribute("aria-expanded", "true");
	});

	it("ends at the model's exact maximum and never offers a larger shared number", async () => {
		const { user } = await openEditor({ budgets: { shared: STANDARD, chat: null }, context: SMALL });
		expect(numbers()).toEqual(["87,000", "190,000", "217,000", "272,000"]);
		screen.getByRole("slider", { name: "Request ceiling" }).focus();
		await user.keyboard("{ArrowLeft}");
		expect(numbers()[3]).toBe("270,000");
		await user.keyboard("{End}{PageUp}");
		expect(numbers()[3]).toBe("272,000");
	});

	it("returns to an exact default that lies between two steps", async () => {
		const { move } = await openEditor({ context: SMALL });
		await move("Compact at", 1);
		expect(numbers()[2]).toBe("220,000");
		await move("Compact at", -1);
		expect(numbers()[2]).toBe("217,000");
		expect(apply()).toHaveAttribute("aria-disabled", "true");
	});

	it("names the shared numbers a smaller model cannot run, and opening it saves nothing", async () => {
		const { user, onSave } = await openEditor({ budgets: { shared: STANDARD, chat: null }, context: SMALL });
		expect(screen.getByTestId("harness-limits-acting")).toHaveTextContent("Stored: 160,000, 350,000, 400,000 and 600,000. GPT-6.3 Astra runs the lower numbers above. Its window is smaller.");
		await user.click(apply());
		expect(onSave).not.toHaveBeenCalled();
	});

	it("replaces only the moved number on a smaller model, and says what it stores", async () => {
		const { user, onSave, move } = await openEditor({ budgets: { shared: STANDARD, chat: null }, context: SMALL });
		await move("Clean down to", -1);
		expect(screen.getByTestId("harness-limits-acting")).toHaveTextContent("Apply stores 85,000, 350,000, 400,000 and 600,000.");
		await user.click(apply());
		expect(onSave).toHaveBeenCalledExactlyOnceWith({ shared: STANDARD, chat: null }, { shared: { ...STANDARD, target: 85_000 }, chat: null });
	});

	const SOL: ModelContext = { ...SMALL, standard: { target: 95_200, cleanup: 190_400, compact: 231_200, ceiling: 272_000 } };
	const TO_240K = { target: 160_000, cleanup: 190_400, compact: 240_000, ceiling: 600_000 };

	it.each([{ scope: "every chat", here: false }, { scope: "only this chat", here: true }])("keeps every stored number the moved one leaves in order, for $scope", async ({ here }) => {
		const { user, onSave, move } = await openEditor({ budgets: { shared: STANDARD, chat: null }, context: SOL });
		if (here) await user.click(own());
		await move("Compact at", 2);
		expect(numbers()).toEqual(["160,000", "190,400", "240,000", "272,000"]);
		expect(screen.getByTestId("harness-limits-acting")).toHaveTextContent("Apply stores 160,000, 190,400, 240,000 and 600,000.");
		await user.click(apply());
		expect(onSave).toHaveBeenCalledExactlyOnceWith({ shared: STANDARD, chat: null }, here ? { shared: STANDARD, chat: TO_240K } : { shared: TO_240K, chat: null });
		expect(numbers()).toEqual(["160,000", "190,400", "240,000", "272,000"]);
	});

	it("runs the set saved on a smaller model unchanged on a larger one", () => {
		expect(budgetOnModel(TO_240K, ASTRA)).toMatchObject({ ...TO_240K, adjusted: {} });
	});

	it("moves nothing on a model too small to set limits on", async () => {
		const tiny: ModelContext = { ...SMALL, standard: { target: 8_000, cleanup: 16_000, compact: 24_000, ceiling: 32_000 }, most: 32_000 };
		const { user, onSave, move } = await openEditor({ context: tiny });
		await move("Compact at", 1);
		await move("Request ceiling", -1);
		expect(numbers()).toEqual(["8,000", "16,000", "24,000", "32,000"]);
		await user.click(own());
		expect(screen.getByTestId("harness-limits-invalid")).toBeInTheDocument();
		await user.click(apply());
		expect(onSave).not.toHaveBeenCalled();
	});

	it("names the account's pi reserve when it compacts earlier", async () => {
		await openEditor({ budgets: { shared: STANDARD, chat: null }, context: { ...ASTRA, pi: { off: false, reserve: 250_000 } } });
		expect(screen.getByTestId("harness-limits-acting")).toHaveTextContent(/^Stored: 160,000, 350,000, 400,000 and 600,000.*reserveTokens/);
	});

	it("stops Compact at where the account's pi reserve begins", async () => {
		const { user } = await openEditor({ context: { ...ASTRA, pi: { off: false, reserve: 150_000 } } });
		screen.getByRole("slider", { name: "Compact at" }).focus();
		await user.keyboard("{End}");
		expect(numbers()[2]).toBe("450,000");
	});

	it.each([
		{ tokens: 390_000, text: "your next message will compact it first" },
		{ tokens: 360_000, text: "a cleanup starts with your next message" },
	])("says before saving what the next message meets with $tokens held", async ({ tokens, text }) => {
		const { move } = await openEditor({ tokens });
		expect(screen.queryByTestId("harness-limits-preview")).toBeNull();
		await move("Compact at", -4);
		expect(screen.getByTestId("harness-limits-preview")).toHaveTextContent(text);
	});

	it("follows another window's change while nothing is moved", async () => {
		await openEditor({ budgets: { shared: SHARED, chat: null } });
		setStored({ shared: { ...SHARED, compact: 310_000 }, chat: null });
		await waitFor(() => expect(numbers()[2]).toBe("310,000"));
		expect(screen.queryByTestId("harness-limits-moved")).toBeNull();
	});

	it("keeps what was moved over another window's change, and says it moved", async () => {
		const { move } = await openEditor({ budgets: { shared: SHARED, chat: null } });
		await move("Compact at", -4);
		setStored({ shared: { ...SHARED, compact: 310_000 }, chat: null });
		expect(await screen.findByTestId("harness-limits-moved")).toBeInTheDocument();
		expect(numbers()[2]).toBe("280,000");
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

	it("never moves against the direction asked", () => {
		expect(allowedStop([0, 5_000, 10_000], 0, { min: 10_000, max: 10_000 }, 5_000)).toBe(5_000);
		expect(allowedStop([0, 5_000, 10_000], 10_000, { min: 0, max: 0 }, 5_000)).toBe(5_000);
	});
});

describe("withBudget", () => {
	const model = { provider: "openai", id: "m", contextWindow: 600_000, context: SMALL } as HarnessModelOption;
	it("leaves the model alone without limits of the user's own", () => {
		expect(withBudget(model, NONE)).toBe(model);
	});
	it("measures against this chat's own limits before the shared ones", () => {
		expect(withBudget(model, { shared: SHARED, chat: OWN })).toMatchObject({ contextWindow: 200_000, limits: { cleanupAt: 90_000, compactAt: 120_000, window: 200_000 } });
	});
});
