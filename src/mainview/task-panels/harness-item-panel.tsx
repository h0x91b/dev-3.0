import type { Context } from "cordis";
import { visibleApprovalText } from "../../shared/visible-text";
import { backgroundTitle, namingArgs, ToolDetail, ToolHeadline, toolSummary } from "../harness/HarnessBlocks";
import { SubagentDetail } from "../harness/SubagentCard";
import type { TFunction } from "../i18n";
import type { HarnessToolResult } from "../../shared/harness-conversation";
import { getHarnessItem, setHarnessItemRegistrar, useHarnessItem } from "../harness/item-tabs";
import type { TaskPanelDef } from "./registry";

/** Item tabs sit after every built-in panel, in opening order. */
const ITEM_PANEL_ORDER = 100;
const TITLE_SUMMARY_CHARS = 40;

/** Cut from the middle, so a file keeps its extension; a surrogate pair and a `⟨U+…⟩` escape each count as one, never split. */
export function clipMiddle(text: string, max: number): string {
	const units = text.match(/⟨[^⟩]*⟩|[\s\S]/gu) ?? [];
	if (units.length <= max) return text;
	const tail = Math.floor((max - 1) / 2);
	return `${units.slice(0, max - 1 - tail).join("")}…${units.slice(units.length - tail).join("")}`;
}

/**
 * A tab's short target, as a person would name it: a file's name (its path is in the panel), a background command's
 * title, another command's first words, a search's pattern, or one short string argument; never a JSON dump (the panel lists the arguments).
 */
export function tabTarget(name: string, args: Record<string, unknown>, result?: HarnessToolResult): string {
	const path = typeof args.path === "string" ? args.path : "";
	if (path && name !== "grep" && name !== "find") return visibleApprovalText(path.split("/").filter(Boolean).pop() ?? path);
	if (name === "bash") return backgroundTitle(name, args, result) ?? toolSummary(name, args, result).trim().split(/\s+/).slice(0, 3).join(" ");
	if (name === "grep" || name === "find" || name === "ls") return toolSummary(name, args);
	const strings = Object.values(args).filter((value): value is string => typeof value === "string" && value.trim() !== "");
	return strings.length === 1 && strings[0].length <= TITLE_SUMMARY_CHARS * 2 ? visibleApprovalText(strings[0].split("\n")[0]) : "";
}

/** The tab's name, also its close button's label and its More row: no control may reorder it. */
export function itemTitle(panelId: string, t: TFunction): string {
	const item = getHarnessItem(panelId);
	if (!item) return panelId;
	if (item.kind === "subagent") {
		const label = item.part?.subagent.label ?? item.result?.subagent?.label ?? (typeof item.args.label === "string" ? item.args.label : "");
		const kind = t("harnessSubagent.kind");
		return label ? `${kind} · ${clipMiddle(visibleApprovalText(label), TITLE_SUMMARY_CHARS)}` : kind;
	}
	const summary = tabTarget(item.name, namingArgs(item.args, item.state), item.result);
	const name = visibleApprovalText(item.name);
	return summary ? `${name} · ${clipMiddle(summary, TITLE_SUMMARY_CHARS)}` : name;
}

function HarnessItemPanel({ panelId }: { panelId: string }) {
	const item = useHarnessItem(panelId);
	if (!item) return null;
	if (item.kind === "subagent") {
		return (
			<div className="flex h-full min-h-0 flex-col gap-3 overflow-auto p-3 text-sm" data-testid="harness-item-panel">
				<SubagentDetail {...item} id={item.callId ?? item.id} />
			</div>
		);
	}
	return (
		<div className="flex h-full min-h-0 flex-col gap-3 overflow-auto p-3 text-sm" data-testid="harness-item-panel">
			<div className="flex min-w-0 items-center gap-2.5">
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
		title: (t) => itemTitle(panelId, t),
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
