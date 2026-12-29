import { useEffect, useMemo } from "react";
import type { Context, Fiber } from "cordis";
import type { HarnessConversation } from "../../shared/harness-conversation";
import type { Task } from "../../shared/types";
import { isDev3Variant } from "../../shared/dev3-agent";
import { ALL_LOCALES } from "../i18n/types";
import { currentLocale, translateIn, useLocale, type Locale } from "../i18n";
import { resolveCommandTitle, type CommandTitle, type ExtensionCommandDef } from "../commands/public";
import "../commands/registry";
import { type HarnessLiveTurn, runningRunIdOf, useHarnessConversation } from "../harness/useHarnessConversation";
import { CordisContext } from "../plugins/react";
import { SlotErrorBoundary } from "../plugins/SlotHost";
import { reportSlotItemFailure, type BuiltinPlugin } from "../plugins/runtime";
import type { SlotEntry } from "../plugins/slot-registry";
import { openTaskPanel, taskCanDock } from "../task-panels/dock-store";
import type { TaskPanelDef, TaskPanelProps } from "../task-panels/registry";
import "../task-panels/registry";
import { frozenCopy, type HarnessPanelDef } from "./public";
import "./registry";
import { ReplyChatContext, replyBlocked, useChatActions } from "./reply";

export const HARNESS_SLOTS_BUILTIN_ID = "builtin:harness-slots";
const SLOT = "harnessPanels";
/** Extension panels list after dev3's own tabs, whatever their `order`. */
const EXTENSION_PANEL_ORDER = 1000;

/** The palette command that opens a panel; it keeps the extension's prefix, so a failing `when` is attributed. */
export function openPanelCommandId(panelId: string): string {
	return `${panelId}#open`;
}

/** "Open ‹title›" in every locale, so the palette shows the user's language without asking the extension again. */
function openTitle(title: CommandTitle): CommandTitle {
	const copy = {} as { en: string } & Partial<Record<Locale, string>>;
	for (const locale of ALL_LOCALES) copy[locale] = translateIn(locale, "harnessPanels.open", { title: resolveCommandTitle(title, locale) });
	return Object.freeze(copy);
}

/** A crashed panel closes its tab; the failure is on its extension's Settings row. */
function ClosePanel({ close }: { close: () => void }) {
	useEffect(close, [close]);
	return null;
}

interface PanelProps {
	entry: SlotEntry<HarnessPanelDef>;
	projectId: string;
	taskId: string;
	close: () => void;
}

function ConversationPanel({ task, ...props }: PanelProps & { task: Task }) {
	const { projectId, taskId } = props;
	const { state, live } = useHarnessConversation(projectId, taskId);
	const conversation = state.status === "ready" ? state.conversation : null;
	const blocked = replyBlocked(conversation, task, !!task.hibernated);
	const chat = useMemo(() => ({ projectId, taskId, blocked }), [projectId, taskId, blocked]);
	return (
		<ReplyChatContext.Provider value={chat}>
			<PanelBody {...props} conversation={conversation} live={live} />
		</ReplyChatContext.Provider>
	);
}

function PanelBody({ entry, projectId, taskId, close, conversation, live }: PanelProps & { conversation: HarnessConversation | null; live: HarnessLiveTurn | null }) {
	const [locale] = useLocale();
	const { actions, pressed } = useChatActions(entry.def.id);
	const messages = useMemo(() => frozenCopy(conversation?.messages ?? []), [conversation?.messages]);
	const running = !!conversation && runningRunIdOf(conversation, live) !== null;
	const Component = entry.def.component;
	return (
		<SlotErrorBoundary slot={SLOT} itemId={entry.def.id} resetKey={entry.def.id} fallback={() => <ClosePanel close={close} />}>
			<CordisContext.Provider value={entry.ctx}>
				<div className="h-full min-h-0 overflow-auto" data-harness-panel={entry.def.id} {...pressed}>
					<Component projectId={projectId} taskId={taskId} locale={locale} messages={messages} running={running} close={close} {...actions} />
				</div>
			</CordisContext.Provider>
		</SlotErrorBoundary>
	);
}

/** The dock tab's body: only a dev3 task has a conversation to show. */
function panelComponent(entry: SlotEntry<HarnessPanelDef>) {
	return function HarnessPanelTab({ taskId, task, close }: TaskPanelProps) {
		if (!task || !isDev3Variant(task)) return null;
		return <ConversationPanel entry={entry} projectId={task.projectId} taskId={taskId} close={close} task={task} />;
	};
}

function taskPanelOf(entry: SlotEntry<HarnessPanelDef>): TaskPanelDef {
	const { id, title, order = 0 } = entry.def;
	return { id, order: EXTENSION_PANEL_ORDER + Math.max(0, order), title: () => resolveCommandTitle(title, currentLocale()), component: panelComponent(entry) };
}

/** Puts one extension panel in the task dock and its "Open" command in the palette; returns their removal. */
function mirror(ctx: Context, entry: SlotEntry<HarnessPanelDef>): () => void {
	const { id, title, order = 0, when } = entry.def;
	const disposers: (() => void)[] = [];
	try {
		disposers.push(ctx.taskPanels.register(taskPanelOf(entry)));
		const open: ExtensionCommandDef = {
			id: openPanelCommandId(id),
			title: openTitle(title),
			scope: "task",
			order,
			// Only for a dev3 task shown with room for a dock (not narrow, not immersive), and only when the extension's own rule says yes.
			when: (cmd) => cmd.harnessTask && !!cmd.taskId && taskCanDock(cmd.taskId) && (!when || when(Object.freeze({ projectId: cmd.projectId ?? "", taskId: cmd.taskId ?? "", locale: cmd.locale })) === true),
			run: (cmd) => {
				if (cmd.taskId && cmd.harnessTask) openTaskPanel(cmd.taskId, id, { activate: true, reveal: true });
			},
		};
		disposers.push(ctx.commands.register(open));
	} catch (err) {
		reportSlotItemFailure(SLOT, id, "guard", "could not be offered", err);
	}
	return () => {
		for (const dispose of disposers) dispose();
	};
}

/** Keeps the dock and the palette in step with `harnessPanels`: an extension that unloads takes both with it. */
export const BUILTIN_HARNESS_SLOTS_PLUGIN: BuiltinPlugin = {
	id: HARNESS_SLOTS_BUILTIN_ID,
	required: true,
	install(ctx: Context): Fiber {
		return ctx.plugin({
			name: HARNESS_SLOTS_BUILTIN_ID,
			inject: ["harnessPanels", "taskPanels", "commands"],
			apply(pluginCtx: Context) {
				const mirrored = new Map<SlotEntry<HarnessPanelDef>, () => void>();
				const sync = () => {
					const live = new Set(pluginCtx.harnessPanels.list());
					for (const [entry, dispose] of mirrored) {
						if (live.has(entry)) continue;
						mirrored.delete(entry);
						dispose();
					}
					for (const entry of live) if (!mirrored.has(entry)) mirrored.set(entry, mirror(pluginCtx, entry));
				};
				pluginCtx.effect(() => {
					sync();
					const unsubscribe = pluginCtx.harnessPanels.subscribe(sync);
					return () => {
						unsubscribe();
						for (const dispose of mirrored.values()) dispose();
						mirrored.clear();
					};
				}, "harness-panels:mirror");
			},
		});
	},
};
