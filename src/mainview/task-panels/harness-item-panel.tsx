import type { Context } from "cordis";
import { visibleApprovalText } from "../../shared/visible-text";
import { ToolDetail, ToolHeadline, toolSummary } from "../harness/HarnessBlocks";
import { getHarnessItem, setHarnessItemRegistrar, useHarnessItem } from "../harness/item-tabs";
import type { TaskPanelDef } from "./registry";

/** Item tabs sit after every built-in panel, in opening order. */
const ITEM_PANEL_ORDER = 100;
const TITLE_SUMMARY_CHARS = 40;

/** Cut from the middle by code point, so a file keeps its extension and no surrogate pair splits. */
export function clipMiddle(text: string, max: number): string {
	const chars = [...text];
	if (chars.length <= max) return text;
	const tail = Math.floor((max - 1) / 2);
	return `${chars.slice(0, max - 1 - tail).join("")}…${chars.slice(chars.length - tail).join("")}`;
}

/** The tab's name, also its close button's label and its More row: no control may reorder it. */
export function itemTitle(panelId: string): string {
	const item = getHarnessItem(panelId);
	if (!item) return panelId;
	// A file's tab names the file; its full path is in the panel.
	const path = typeof item.args.path === "string" ? item.args.path : "";
	const summary = path ? visibleApprovalText(path.split("/").filter(Boolean).pop() ?? path) : toolSummary(item.name, item.args);
	const name = visibleApprovalText(item.name);
	return summary ? `${name} · ${clipMiddle(summary, TITLE_SUMMARY_CHARS)}` : name;
}

function HarnessItemPanel({ panelId }: { panelId: string }) {
	const item = useHarnessItem(panelId);
	if (!item) return null;
	return (
		<div className="flex h-full min-h-0 flex-col gap-2 overflow-auto p-3 text-sm" data-testid="harness-item-panel">
			<div className="flex min-w-0 items-start gap-2">
				<ToolHeadline name={item.name} args={item.args} result={item.result} state={item.state} wrap />
			</div>
			<ToolDetail {...item} fill />
		</div>
	);
}

function itemPanelDef(panelId: string): TaskPanelDef {
	return {
		id: panelId,
		order: ITEM_PANEL_ORDER,
		foldable: true,
		title: () => itemTitle(panelId),
		component: function HarnessItemTab() {
			return <HarnessItemPanel panelId={panelId} />;
		},
	};
}

/** Lets a conversation row open as a dock tab while the task-panels built-in runs. */
export function installHarnessItemTabs(ctx: Context): void {
	ctx.effect(() => {
		setHarnessItemRegistrar((panelId) => ctx.taskPanels.register(itemPanelDef(panelId)));
		return () => setHarnessItemRegistrar(null);
	}, "task-panels:harness-items");
}
