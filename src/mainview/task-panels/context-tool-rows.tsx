/** One row per tool of an extension or an MCP server, with its switch: the same in the Tools and the MCP cards. */
import { useId, useState } from "react";
import { approxTokens, type HarnessContextItem } from "../../shared/harness-context";
import { formatTokens } from "../harness/composer-commands";
import type { TranslationKey } from "../i18n";
import { useT } from "../i18n";
import type { ContextChoices } from "./context-choices";
import { Act, RowToggle, Switch } from "./context-parts";

const FIRST_TOOLS = 4;

export interface ToolView {
	item: HarnessContextItem;
	label: string;
	/** What its definition weighs, declared or not. */
	tokens: number;
	/** The newest request carried it. */
	declared: boolean;
	/** Came into this running chat in the last day. */
	fresh: boolean;
	/** Its own switch, whatever its group's says. */
	on: boolean;
	/** What this chat's next message will change about it. */
	waits: "on" | "off" | null;
}

/** `key`: how the choices name the tool. `groupOff`: before and after the clicks that wait. */
export function toolView(item: HarnessContextItem, key: string, label: string, { chosen, applied }: ContextChoices, groupOff: { was: boolean; is: boolean } = { was: false, is: false }): ToolView {
	const [was, is] = [groupOff.was || applied.toolsOff.includes(key), groupOff.is || chosen.toolsOff.includes(key)];
	return { item, label, tokens: approxTokens(item.chars || (item.onDemandChars ?? 0)), declared: !item.onDemand, fresh: isFresh(item), on: !chosen.toolsOff.includes(key), waits: was === is ? null : is ? "off" : "on" };
}

const rank = (tool: ToolView) => (tool.fresh ? -1 : tool.declared ? 0 : tool.item.off ? 1 : 2);
/** By what the newest message went out with, never by a waiting click: a row stays under the pointer. */
export const byState = (a: ToolView, b: ToolView) => rank(a) - rank(b) || a.label.localeCompare(b.label);

export const declaredTokens = (tools: readonly ToolView[]) => tools.reduce((total, tool) => total + (tool.declared ? tool.tokens : 0), 0);

const NEW_FOR_MS = 24 * 60 * 60 * 1000;
export const isFresh = ({ addedAt }: HarnessContextItem) => !!addedAt && Date.now() - Date.parse(addedAt) < NEW_FOR_MS;

export function NewMark() {
	const t = useT();
	return <span className="shrink-0 rounded-full bg-accent/15 px-1.5 text-micro font-medium text-accent" data-testid="context-tool-new">{t("contextPanel.tools.new")}</span>;
}

export const size = (tokens: number) => `≈${formatTokens(tokens)}`;

/** The first few with every one that is off, and the rest on a click. `groupOff`: the whole group is off, so no switch here does anything. */
export function ToolRows({ tools, groupOff, disabled, onToggle }: { tools: readonly ToolView[]; groupOff?: boolean; disabled: boolean; onToggle: (tool: ToolView) => void }) {
	const t = useT();
	const [all, setAll] = useState(false);
	const pastOff = tools.some((tool) => tool.item.off) ? tools.filter((tool) => rank(tool) < 2).length : 0;
	const shown = all ? tools : tools.slice(0, Math.max(FIRST_TOOLS, pastOff));
	return (
		<>
			<ul>{shown.map((tool) => <ToolRow key={tool.item.name} tool={tool} groupOff={!!groupOff} disabled={disabled || !!groupOff} onToggle={() => onToggle(tool)} />)}</ul>
			{tools.length > shown.length && <div className="-ms-1.5"><Act onClick={() => setAll(true)}>{t("contextPanel.showMore", { more: tools.length - shown.length })}</Act></div>}
		</>
	);
}

function ToolRow({ tool, groupOff, disabled, onToggle }: { tool: ToolView; groupOff: boolean; disabled: boolean; onToggle: () => void }) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const detailId = useId();
	const { item, label, waits } = tool;
	const on = tool.on && !groupOff;
	const [state, tone]: [TranslationKey, string] =
		waits ? [waits === "on" ? "contextPanel.toolState.willBeOn" : "contextPanel.toolState.willBeOff", "text-accent"]
		: item.off ? ["contextPanel.toolState.off", ""]
		: tool.declared ? ["contextPanel.skillState.here", "text-success-strong"]
		: ["contextPanel.toolState.onDemand", ""];
	return (
		<li data-testid="context-tool">
			<div className="flex items-center gap-1">
				<RowToggle open={open} onToggle={() => setOpen(!open)} controls={detailId}>
					<span className="flex min-w-0 items-center gap-1.5">
						<span className={`font-mono text-xs ${open ? "break-all" : "truncate"} ${on ? "text-fg" : "text-fg-2"}`}>{label}</span>
						{tool.fresh && on && <NewMark />}
					</span>
					<span className="block truncate text-micro tabular-nums text-fg-3">
						<span className={tone}>{t(state)}</span>
						{` · ${size(tool.tokens)}`}
						{!open && item.detail && ` · ${item.detail}`}
					</span>
				</RowToggle>
				<Switch on={on} disabled={disabled} label={t("contextPanel.tools.switch", { name: label })} onToggle={onToggle} testId="context-tool-switch" />
			</div>
			{open && <p id={detailId} className="break-words pb-1.5 ps-[18px] text-xs text-fg-2 text-pretty">{item.detail ?? t("contextPanel.tools.noDescription")}</p>}
		</li>
	);
}
