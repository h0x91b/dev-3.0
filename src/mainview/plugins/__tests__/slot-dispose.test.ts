import type { Context, Fiber } from "cordis";
import { getAppRoot, observeAppSlots } from "../root";
import { resetPluginsForTests } from "../runtime";
import type { SlotItem, SlotRegistry } from "../slot-registry";
import { importAppSlots } from "./app-slots";

/** A context slot, a contribution slot and a public-contract slot. */
const SLOTS = ["sidebar", "taskMenu", "commands", "harnessPanels"];

/** Slots that copy only their public fields on register, so a probe's `region` does not survive. */
const PUBLIC_CONTRACT_SLOTS = new Set(["commands", "harnessMarkdownBlocks", "harnessPanels", "harnessToolRenderers"]);

type AnySlot = SlotRegistry<SlotItem>;

let slots: Map<string, AnySlot>;

beforeAll(importAppSlots, 30_000);

beforeEach(() => {
	resetPluginsForTests();
	slots = new Map();
	getAppRoot();
	observeAppSlots((slot) => slots.set(slot.name, slot));
});

async function settle(): Promise<void> {
	for (let tick = 0; tick < 50; tick++) await Promise.resolve();
}

/** A plugin, and a plugin nested inside it, both registering into `slot`. */
function contributor(slot: string, prefix: string): Fiber {
	// `title`/`run` satisfy the public command contract, `languages`/`tools`/`render` the harness ones; each keeps only its own fields (no region).
	const probe = (id: string): SlotItem & Record<string, unknown> => ({ id, region: "probe-region", component: () => null, title: "Probe", run: () => {}, languages: ["probe"], tools: ["probe"], render: () => null });
	return getAppRoot().plugin({
		name: `${prefix}-parent`,
		inject: [slot],
		apply(ctx: Context) {
			const registry = (ctx as unknown as Record<string, AnySlot>)[slot];
			registry.register(probe(`${prefix}:a`));
			registry.register(probe(`${prefix}:b`));
			ctx.plugin({
				name: `${prefix}-child`,
				inject: [slot],
				apply(child: Context) {
					(child as unknown as Record<string, AnySlot>)[slot].register(probe(`${prefix}:child`));
				},
			});
		},
	});
}

const ids = (slot: AnySlot) => slot.list().map((entry) => entry.def.id).sort();

describe("slot dispose", () => {
	it.each(SLOTS)("%s: unloading a plugin removes everything it and its sub-plugins registered, and nothing else", async (name) => {
		const slot = slots.get(name)!;
		const keeper = contributor(name, "keeper");
		const leaving = contributor(name, "leaving");
		await settle();
		expect(ids(slot)).toEqual(["keeper:a", "keeper:b", "keeper:child", "leaving:a", "leaving:b", "leaving:child"]);
		const regionBefore = slot.listRegion("probe-region");
		const keepsRegions = regionBefore.length > 0 || !PUBLIC_CONTRACT_SLOTS.has(name);
		const notified = vi.fn();
		const unsubscribe = slot.subscribe(notified);

		await leaving.dispose();

		expect(ids(slot)).toEqual(["keeper:a", "keeper:b", "keeper:child"]);
		if (keepsRegions) {
			expect(slot.listRegion("probe-region").map((entry) => entry.def.id).sort()).toEqual(["keeper:a", "keeper:b", "keeper:child"]);
			expect(slot.listRegion("probe-region")).not.toBe(regionBefore);
		}
		expect(notified).toHaveBeenCalled();
		unsubscribe();

		// The ids are free again: a reloaded plugin may take them back.
		contributor(name, "leaving");
		await settle();
		expect(ids(slot)).toHaveLength(6);
		await keeper.dispose();
	});
});
