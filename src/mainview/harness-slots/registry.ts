import type { Context } from "cordis";
import { defineAppSlot } from "../plugins/root";
import { isBuiltinItem, SlotRegistry, type SlotItem } from "../plugins/slot-registry";
import type { ReactNode } from "react";
import { isBuiltinContext, refuseReservedId, reportSlotItemFailure, runItem } from "../plugins/runtime";
import {
	toMarkdownBlockItem,
	toPanelItem,
	toToolRendererItem,
	type HarnessMarkdownBlockDef,
	type HarnessPanelDef,
	type HarnessToolRendererDef,
} from "./public";

// Public since extension API 1.3.0: an extension registers the items its manifest declares
// (`contributes.harnessMarkdownBlocks` / `harnessToolRenderers` / `harnessPanels`).
declare module "cordis" {
	interface Context {
		harnessMarkdownBlocks: HarnessMarkdownBlocksRegistry;
		harnessToolRenderers: HarnessToolRenderersRegistry;
		harnessPanels: HarnessPanelsRegistry;
	}
}

/** A slot whose items always pass the public check; a `builtin:` id is only for dev3's own plugins. */
abstract class HarnessSlotRegistry<Item extends SlotItem> extends SlotRegistry<Item> {
	protected abstract check(def: Item): Item;

	override register(def: Item): () => void {
		const id: unknown = def?.id;
		if (typeof id !== "string" || id.length === 0) throw new Error(`A ${this.noun} needs an id: "<extension id>:<item id>"`);
		// Reached through a plugin's context, `this.ctx` is the caller's (see SlotRegistry.register).
		if (isBuiltinItem(id) && !isBuiltinContext(this.ctx)) throw refuseReservedId(this, id, this.ctx);
		return super.register(this.check(def));
	}
}

export class HarnessMarkdownBlocksRegistry extends HarnessSlotRegistry<HarnessMarkdownBlockDef> {
	constructor(ctx: Context) {
		super(ctx, "harnessMarkdownBlocks", { kind: "contribute", noun: "markdown block renderer" });
	}
	protected check(def: HarnessMarkdownBlockDef) {
		return toMarkdownBlockItem(def);
	}
}

export class HarnessToolRenderersRegistry extends HarnessSlotRegistry<HarnessToolRendererDef> {
	constructor(ctx: Context) {
		super(ctx, "harnessToolRenderers", { kind: "contribute", noun: "tool renderer" });
	}
	protected check(def: HarnessToolRendererDef) {
		return toToolRendererItem(def);
	}
}

export class HarnessPanelsRegistry extends HarnessSlotRegistry<HarnessPanelDef> {
	constructor(ctx: Context) {
		super(ctx, "harnessPanels", { kind: "contribute", noun: "conversation panel" });
	}
	protected check(def: HarnessPanelDef) {
		return toPanelItem(def);
	}
}

export const getHarnessMarkdownBlocksRegistry = defineAppSlot((root) => new HarnessMarkdownBlocksRegistry(root));
export const getHarnessToolRenderersRegistry = defineAppSlot((root) => new HarnessToolRenderersRegistry(root));
export const getHarnessPanelsRegistry = defineAppSlot((root) => new HarnessPanelsRegistry(root));

/** What an item's `render` returned, or null to pass on: a throw, nothing, or a promise, which React would wait for forever. */
export function drawItem(slot: string, def: SlotItem, draw: () => unknown): ReactNode {
	try {
		const drawn = runItem(def.id, draw);
		if (typeof (drawn as { then?: unknown } | null | undefined)?.then === "function") throw new Error("it returned a promise; render must return elements");
		return drawn === undefined || drawn === false ? null : (drawn as ReactNode);
	} catch (err) {
		reportItemThrow(slot, def, "render() threw", err);
		return null;
	}
}

// Keyed on the def, so a reloaded item with the same id reports again; a block re-rendered per streamed token does not.
const reportedThrows = new WeakSet<object>();

/** A callback of an item threw: reported to its extension, and logged once per item. */
export function reportItemThrow(slot: string, def: SlotItem, what: string, err: unknown): void {
	reportSlotItemFailure(slot, def.id, "callback", what, err);
	if (reportedThrows.has(def)) return;
	reportedThrows.add(def);
	console.error(`[${slot}] ${def.id} ${what}`, err);
}
