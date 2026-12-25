import { Context, type Fiber } from "cordis";
import { SlotRegistry, type SlotItem, type SlotKind } from "../slot-registry";
import { BoardViewRegistry } from "../../board-views/registry";

interface TestItem extends SlotItem {
	label?: string;
}

declare module "cordis" {
	interface Context {
		testSlot: SlotRegistry<TestItem>;
	}
}

interface Case {
	title: string;
	kind: SlotKind;
	noun: string;
	name: "testSlot" | "boardViews";
	create(root: Context): SlotRegistry<TestItem>;
}

// Also satisfies the public command contract (`title`, `run`).
const view = { component: () => null, supportsNarrow: true, label: "x", title: "x", run: () => {} };

const CASES: Case[] = [
	{
		title: "BoardViewRegistry",
		kind: "replace",
		noun: "board view",
		name: "boardViews",
		create: (root) => new BoardViewRegistry(root) as unknown as SlotRegistry<TestItem>,
	},
	{
		title: "a contribution slot",
		kind: "contribute",
		noun: "header item",
		name: "testSlot",
		create: (root) => new SlotRegistry<TestItem>(root, "testSlot", { kind: "contribute", noun: "header item" }),
	},
];

describe("builtinsFirst", () => {
	async function registerAll(registry: SlotRegistry<TestItem>, root: Context, items: TestItem[]): Promise<void> {
		await root.plugin({
			name: "mixed",
			inject: [registry.name as "testSlot"],
			apply(ctx: Context) {
				for (const item of items) ctx.testSlot.register(item);
			},
		});
	}

	const items: TestItem[] = [{ id: "builtin:b", order: 20 }, { id: "ext:low", order: -1000 }, { id: "builtin:a", order: 10 }, { id: "ext:high", order: 5 }];

	it("puts every built-in before every extension, then sorts each by order", async () => {
		const root = new Context();
		const registry = new SlotRegistry<TestItem>(root, "testSlot", { kind: "contribute", noun: "item", builtinsFirst: true });
		await registerAll(registry, root, items);
		expect(registry.list().map((entry) => entry.def.id)).toEqual(["builtin:a", "builtin:b", "ext:low", "ext:high"]);
	});
});

describe.each(CASES)("SlotRegistry contract: $title", ({ noun, name, create }) => {
	let root: Context;
	let registry: SlotRegistry<TestItem>;

	beforeEach(() => {
		root = new Context();
		registry = create(root);
		refusals = [];
	});

	let refusals: string[];

	/** A plugin that registers `items` into the slot under test, through its own context. */
	async function plugin(pluginName: string, items: TestItem[]): Promise<Fiber> {
		const fiber = root.plugin({
			name: pluginName,
			inject: [name],
			apply(ctx: Context) {
				for (const item of items) {
					try {
						(ctx[name] as SlotRegistry<TestItem>).register({ ...view, ...item });
					} catch (err) {
						refusals.push((err as Error).message);
					}
				}
			},
		});
		return await fiber;
	}

	const ids = () => registry.list().map((entry) => entry.def.id);

	it("lists, gets and notifies, with the registering plugin's context on the entry", async () => {
		const listener = vi.fn();
		registry.subscribe(listener);
		const fiber = await plugin("p1", [{ id: "p1:a" }, { id: "p1:b" }]);
		expect(ids()).toEqual(["p1:a", "p1:b"]);
		expect(registry.get("p1:a")?.ctx.fiber).toBe(fiber);
		expect(listener).toHaveBeenCalled();
	});

	it("removes a plugin's entries when the plugin is disposed", async () => {
		const fiber = await plugin("p1", [{ id: "p1:a" }]);
		await plugin("p2", [{ id: "p2:a" }]);
		await fiber.dispose();
		expect(ids()).toEqual(["p2:a"]);
		expect(registry.get("p1:a")).toBeUndefined();
	});

	it("lets the first live registration win and tells onRefused who was refused", async () => {
		const refused = vi.fn();
		registry.onRefused(refused);
		const owner = await plugin("owner", [{ id: "shared" }]);
		const thief = await plugin("thief", [{ id: "shared" }]);
		expect(refused).toHaveBeenCalledTimes(1);
		expect(refused.mock.calls[0][0]).toBe("shared");
		expect(refused.mock.calls[0][1].fiber).toBe(thief);
		expect(registry.get("shared")?.ctx.fiber).toBe(owner);
		expect(refusals.map((m) => m.toLowerCase())).toEqual([`${noun} "shared" is already registered`]);
	});
});
