import { type ReactNode, useId, useState } from "react";
import type { HarnessContextItem } from "../../shared/harness-context";
import { extensionToolKey } from "../../shared/harness-context-choices";
import { openExtensionSettings } from "../harness/extension-settings";
import { HarnessIcon } from "../harness/HarnessIcon";
import { useLocale, useT } from "../i18n";
import type { ContextChoices } from "./context-choices";
import { Card, Note, RING, RowToggle, Switch } from "./context-parts";
import { byState, declaredTokens, NewMark, size, ToolRows, type ToolView, toolView } from "./context-tool-rows";

interface ExtensionView {
	id: string;
	name: string;
	tools: ToolView[];
	off: boolean;
}

/** Every extension the chat runs with, its tools under it; one with a new tool first, then by name. */
function extensionsOf(items: readonly HarnessContextItem[], choices: ContextChoices, locale: string): ExtensionView[] {
	const byId = new Map<string, ExtensionView>();
	for (const item of items) {
		const { id, name } = item.extension ?? { id: item.name, name: item.name };
		const off = choices.chosen.extensionsOff.includes(id);
		const view = byId.get(id) ?? { id, name, tools: [], off };
		if (item.section === "tools") view.tools.push(toolView(item, extensionToolKey(id, item.name), item.name, choices, { was: choices.applied.extensionsOff.includes(id), is: off }));
		byId.set(id, view);
	}
	const fresh = (view: ExtensionView) => view.tools.some((tool) => tool.fresh);
	return [...byId.values()].map((view) => ({ ...view, tools: view.tools.sort(byState) })).sort((a, b) => Number(fresh(b)) - Number(fresh(a)) || a.name.localeCompare(b.name, locale));
}

/** The chat's extensions with their tools and switches. `items`: the extensions and the tools that come from one. */
export function ExtensionsCard({ id, items, choices, foreign, cacheNote }: { id: string; items: HarnessContextItem[]; choices: ContextChoices; foreign: boolean; cacheNote: string | null }) {
	const t = useT();
	const [locale] = useLocale();
	const extensions = extensionsOf(items, choices, locale);
	const tools = extensions.flatMap((extension) => (extension.off ? extension.tools.map((tool) => ({ ...tool, on: false })) : extension.tools));
	const tokens = declaredTokens(tools);
	return (
		<Card id={id} title={t("contextPanel.section.extensions")} meta={tools.length > 0 ? facts(t("contextPanel.tools.onOf", { on: tools.filter((tool) => tool.on).length, all: tools.length }), tokens > 0 && size(tokens)) : undefined} testId="context-section-extensions">
			{tools.length > 0 && cacheNote && <Note tone="plain" testId="context-tools-cache-note">{cacheNote}</Note>}
			{extensions.length > 0 ? <ul>{extensions.map((extension) => <ExtensionRow key={extension.id} extension={extension} choices={choices} />)}</ul>
				: <p className="text-xs text-fg-3 text-pretty">{t(foreign ? "contextPanel.tools.foreign" : "contextPanel.tools.none")}</p>}
			<div className="mt-2 flex flex-col gap-1 border-t border-edge/60 pt-2 text-xs text-fg-3">
				{tools.length > 0 && <p className="text-pretty">{t("contextPanel.tools.help")}</p>}
				<button type="button" onClick={openExtensionSettings} className={`flex items-center gap-1 self-start rounded py-0.5 font-medium text-accent hover:text-accent-emphasis ${RING}`} data-testid="context-extension-settings">
					{t("contextPanel.tools.settings")}
					<HarnessIcon name="external-link" className="size-3" />
				</button>
			</div>
		</Card>
	);
}

const facts = (...parts: (string | false)[]) => parts.filter(Boolean).join(" · ");
const Facts = ({ children }: { children: ReactNode }) => <span className="block text-micro tabular-nums text-fg-3">{children}</span>;

function ExtensionRow({ extension: { id, name, tools, off }, choices }: { extension: ExtensionView; choices: ContextChoices }) {
	const t = useT();
	const [open, setOpen] = useState(true);
	const detailId = useId();
	if (tools.length === 0) {
		return (
			<li className="border-t border-edge/40 py-2 ps-[18px] first:border-t-0" data-testid="context-extension">
				<span className="block truncate" title={name}>{name}</span>
				<Facts>{t("contextPanel.tools.noTools")}</Facts>
			</li>
		);
	}
	const on = off ? 0 : tools.filter((tool) => tool.on).length;
	const tokens = declaredTokens(tools);
	return (
		<li className="border-t border-edge/40 py-1 first:border-t-0" data-testid="context-extension">
			<div className="flex items-center gap-1">
				<RowToggle open={open} onToggle={() => setOpen(!open)} controls={detailId}>
					<span className="flex min-w-0 items-center gap-1.5">
						<span className={`truncate ${off ? "text-fg-2" : ""}`} title={name}>{name}</span>
						{!open && !off && tools.some((tool) => tool.fresh) && <NewMark />}
					</span>
					<Facts>{facts(t("contextPanel.tools.onOf", { on, all: tools.length }), tokens > 0 && size(tokens))}</Facts>
				</RowToggle>
				<Switch on={!off} disabled={!choices.ready} label={t("contextPanel.tools.switchAll", { name })} onToggle={() => choices.change({ kind: "extension-tools", extension: id, on: off })} testId="context-extension-switch" />
			</div>
			{on < tools.length && <p className="pb-1 ps-[18px] text-xs text-fg-2 text-pretty" data-testid="context-extension-note">{t("contextPanel.tools.stillRuns")}</p>}
			{open && (
				<div id={detailId} className="ps-[18px]">
					<ToolRows tools={tools} groupOff={off} disabled={!choices.ready} onToggle={(tool) => choices.change({ kind: "tool", extension: id, tool: tool.item.name, on: !tool.on })} />
				</div>
			)}
		</li>
	);
}
