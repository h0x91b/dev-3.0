import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Context, type Fiber } from "cordis";
import { I18nProvider } from "../../i18n";
import { SlotRegistry } from "../slot-registry";
import { SlotItems, type ContributionSlotItem, type SlotItemMenuRequest, type SlotItemProps, type SlotUserLayout } from "../SlotItems";

vi.mock("../../rpc", () => ({ api: { request: {} } }));

interface Scope {
	hasPr: boolean;
}
type Item = ContributionSlotItem<Scope>;

declare module "cordis" {
	interface Context {
		itemsTestSlot: SlotRegistry<Item>;
	}
}

/** Inline: a plain button. In More: a proper menu row. */
function Button({ label }: { label: string }) {
	return function ItemButton({ placement }: SlotItemProps) {
		return placement === "inline"
			? <button type="button">{label}</button>
			: <button type="button" role="menuitem">{label}</button>;
	};
}

let root: Context;
let registry: SlotRegistry<Item>;

beforeEach(() => {
	root = new Context();
	registry = new SlotRegistry<Item>(root, "itemsTestSlot", { kind: "contribute", noun: "test item" });
});

async function plugin(name: string, items: Array<Partial<Item> & { id: string }>): Promise<Fiber> {
	const fiber = root.plugin({
		name,
		inject: ["itemsTestSlot"],
		apply(ctx: Context) {
			for (const item of items) ctx.itemsTestSlot.register({ component: Button({ label: item.id }), ...item });
		},
	});
	return await act(async () => await fiber);
}

interface Props {
	scope?: Scope;
	budget?: number;
	region?: string;
	layout?: SlotUserLayout;
	onItemMenu?: (request: SlotItemMenuRequest) => void;
}

function renderItems(props: Props = {}) {
	const ui = (p: Props) => (
		<I18nProvider>
			<SlotItems registry={registry} scope={p.scope ?? { hasPr: false }} budget={p.budget} region={p.region} layout={p.layout} onItemMenu={p.onItemMenu} />
		</I18nProvider>
	);
	const result = render(ui(props));
	return { ...result, rerenderWith: (next: Props) => result.rerender(ui(next)) };
}

/** Labels drawn in the bar (the More trigger has no text). */
const inlineLabels = () => screen.queryAllByRole("button").map((b) => b.textContent).filter((text) => text !== "");
const more = () => screen.getByRole("button", { name: "More" });
const menuLabels = () => screen.getAllByRole("menuitem").map((row) => row.textContent);

describe("SlotItems: order and lifecycle", () => {
	it("isolates a crashing item: its neighbours still render", async () => {
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		const Boom = () => {
			throw new Error("boom");
		};
		await plugin("good", [{ id: "builtin:before", order: 1 }, { id: "builtin:after", order: 3 }]);
		await plugin("bad", [{ id: "builtin:bad", order: 2, component: Boom }]);
		renderItems();
		expect(inlineLabels()).toEqual(["builtin:before", "builtin:after"]);
		expect(errors.mock.calls.some((call) => String(call[0]).includes("builtin:bad"))).toBe(true);
		errors.mockRestore();
	});

	it("re-evaluates when() as the scope changes, and hides an item whose when() throws", async () => {
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		await plugin("p", [
			{ id: "builtin:always" },
			{ id: "builtin:pr", when: (scope) => scope.hasPr },
			{ id: "builtin:broken", when: () => { throw new Error("nope"); } },
		]);
		const { rerenderWith } = renderItems({ scope: { hasPr: false } });
		expect(inlineLabels()).toEqual(["builtin:always"]);
		rerenderWith({ scope: { hasPr: true } });
		expect(inlineLabels()).toEqual(["builtin:always", "builtin:pr"]);
		rerenderWith({ scope: { hasPr: false } });
		expect(inlineLabels()).toEqual(["builtin:always"]);
		errors.mockRestore();
	});

	it("removes a plugin's items when the plugin is disposed", async () => {
		const fiber = await plugin("gone", [{ id: "builtin:gone" }]);
		await plugin("stays", [{ id: "builtin:stays" }]);
		renderItems();
		expect(inlineLabels()).toEqual(["builtin:gone", "builtin:stays"]);
		await act(async () => {
			await fiber.dispose();
		});
		await waitFor(() => expect(inlineLabels()).toEqual(["builtin:stays"]));
	});
});

describe("SlotItems: placement by origin (bible §5.1, §5.12)", () => {
	it("never budgets or folds a built-in, even past the budget", async () => {
		await plugin("p", [{ id: "builtin:1" }, { id: "builtin:2" }, { id: "builtin:3" }, { id: "builtin:4" }, { id: "builtin:5" }]);
		renderItems({ budget: 2 });
		expect(inlineLabels()).toEqual(["builtin:1", "builtin:2", "builtin:3", "builtin:4", "builtin:5"]);
		expect(screen.queryByRole("button", { name: "More" })).toBeNull();
	});

	it("starts extension items in More", async () => {
		await plugin("builtins", [{ id: "builtin:a" }]);
		await plugin("ext", [{ id: "ext:x" }]);
		renderItems();
		expect(inlineLabels()).toEqual(["builtin:a"]);
		fireEvent.click(more());
		expect(menuLabels()).toEqual(["ext:x"]);
	});
});

describe("SlotItems: the user's layout and the item menu", () => {
	it("drops what the user hid", async () => {
		await plugin("builtins", [{ id: "builtin:a" }, { id: "builtin:b" }]);
		renderItems({ layout: { hidden: ["builtin:a"] } });
		expect(inlineLabels()).toEqual(["builtin:b"]);
	});
});

