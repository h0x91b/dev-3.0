import { memo, useEffect, useMemo, useState } from "react";
import Tooltip from "../components/Tooltip";
import { useSharedNow } from "../hooks/useNow";
import { redactSecrets } from "../../shared/redact-secrets";
import { commandGist, commandName } from "../../shared/background-command";
import type { HarnessActiveCommand, HarnessFailedCommand, HarnessCommandOutput, HarnessCommandPart, HarnessCommandsRunningPart } from "../../shared/harness-conversation";
import { type TranslationKey, useLocale, useT } from "../i18n";
import { visibleApprovalText, visibleBidi } from "../../shared/visible-text";
import { api } from "../rpc";
import { useDockTabIcon } from "../task-panels/dock-store";
import { ToolCard, type ToolCardProps, ToolDetail } from "./HarnessBlocks";
import { HarnessIcon } from "./HarnessIcon";
import { ItemScopeContext, itemPanelId, openHarnessItem, publishHarnessItem, useItemInFront, useItemTabOpen, useItemTabsAvailable } from "./item-tabs";
import { SMALL_ACTION } from "./small-action";
import { StopCommandButton } from "./StopSubagentButton";
import { SubagentStateMark } from "./SubagentStateMark";
import { formatDuration } from "./tool-outcome";

const OUTPUT_POLL_MS = 1_000;

/** One item, and one tab, from its first state to its result. */
const commandItemId = (commandId: string) => `command/${commandId}`;

/** The output so far, read again every second while someone looks at it; asked for by nobody, it costs nothing. */
function useCommandTail(projectId: string, taskId: string, commandId: string, wanted: boolean) {
	const [tail, setTail] = useState<HarnessCommandOutput>();
	useEffect(() => {
		if (!wanted) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let current = true;
		const read = async () => {
			// A failed read is no news: the next one may get through.
			const output = await api.request.getHarnessCommandOutput({ projectId, taskId, commandId }).catch(() => undefined);
			if (!current) return;
			if (output !== undefined) setTail(output);
			if (output?.output !== null) timer = setTimeout(read, OUTPUT_POLL_MS);
		};
		void read();
		return () => {
			current = false;
			clearTimeout(timer);
		};
	}, [projectId, taskId, commandId, wanted]);
	return tail;
}

/** Parent and preview count from the same snapshot, even if the user hovers minutes later. */
export function Elapsed({ command, received }: { command: HarnessActiveCommand; received: number }) {
	const [locale] = useLocale();
	const now = useSharedNow(1_000);
	return <time className="tabular-nums" data-testid="harness-command-elapsed">{formatDuration(command.elapsedMs + Math.max(0, now - received), locale, { whole: true })}</time>;
}

type PreviewCommand = HarnessActiveCommand | HarnessFailedCommand;

function CommandStatus({ command }: { command: PreviewCommand }) {
	const t = useT();
	const end = useCommandEndWords();
	if ("cause" in command) return <span className="text-danger">{end(command)}</span>;
	if (command.stuck) return <span className="text-warning-strong">{t("harnessCommand.stuck")}</span>;
	return t(command.state === "stopping" ? "harnessSubagent.stopping" : command.elsewhere ? "harnessSubagent.elsewhere" : command.service ? "harnessCommand.service" : "harness.toolRunning");
}

type CommandView = { projectId: string; taskId: string; received: number };

/** Only the named command gets a live tail, and only after hover intent or keyboard focus. */
export function CommandPreview({ command, others = [], ...view }: CommandView & { command: PreviewCommand; others?: PreviewCommand[] }) {
	const t = useT();
	const [locale] = useLocale();
	const active = "state" in command ? command : null;
	const tail = useCommandTail(view.projectId, view.taskId, command.commandId, !!active && !active.elsewhere);
	const ended = tail?.output === null;
	const started = active && new Date(view.received - active.elapsedMs);
	const output = tail?.output?.trimEnd();
	const line = output && output.slice(Math.max(output.lastIndexOf("\n"), output.lastIndexOf("\r")) + 1);
	const last = !line ? t("harnessCommand.waiting") : typeof tail?.quietMs === "number"
		? t("harnessCommand.lastOutput", { age: formatDuration(tail.quietMs, locale, { whole: true }) })
		: t("harness.toolOutput");
	return (
		<span className="flex flex-col gap-1.5">
			<span className="flex items-baseline justify-between gap-3">
				<strong className={`min-w-0 text-sm font-semibold ${command.title ? "" : "font-mono"}`}>{commandName(command)}</strong>
				<span className="max-w-[45%] shrink-0 text-end text-fg-2">{ended ? t("harnessCommand.ended") : <CommandStatus command={command} />}</span>
			</span>
			{command.title && <code className="streamer-private line-clamp-2 rounded-md bg-fg/5 px-2 py-1">$ {commandGist(command.command)}</code>}
			{active && started && <span className="tabular-nums text-fg-2">
				{t("harnessCommand.startedAt", { time: started.toLocaleTimeString(locale) })}
				{!ended && <> · <Elapsed command={active} received={view.received} /></>}
			</span>}
			{tail && !ended && <span className="border-t border-edge pt-1.5">
				<span className="block tabular-nums text-fg-2">{last}</span>
				{line && <code dir="auto" className="streamer-private mt-1 line-clamp-2">{visibleBidi(redactSecrets(line.slice(0, 2048)))}</code>}
			</span>}
			{others.map((each) => (
				<span key={each.commandId} className="flex items-center gap-3 border-t border-edge pt-1.5">
					<span className="min-w-0 flex-1 truncate">{commandName(each)}</span>
					<span className="text-fg-2"><CommandStatus command={each} /></span>
					{"state" in each && <Elapsed command={each} received={view.received} />}
				</span>
			))}
		</span>
	);
}

export function ActiveCommandRow({ command, projectId, taskId, received, open, onToggle }: CommandView & { command: HarnessActiveCommand; open: boolean; onToggle: () => void }) {
	const t = useT();
	const { commandId, command: text, title, state, elsewhere } = command;
	const itemId = commandItemId(commandId);
	const panelId = itemPanelId(taskId, itemId);
	const asTab = useItemTabsAvailable(taskId);
	const tabIcon = useDockTabIcon();
	const tabOpen = useItemTabOpen(taskId, panelId);
	const inFront = useItemInFront(taskId, panelId) && asTab;
	const shown = open && !asTab;
	const tail = useCommandTail(projectId, taskId, commandId, (tabOpen || shown) && !elsewhere)?.output ?? "";
	const item = useMemo<ToolCardProps>(() => ({ id: itemId, name: "bash", args: { command: text, background: true, ...(title ? { title } : {}) }, state: "running", tail, projectId, taskId }), [itemId, text, title, tail, projectId, taskId]);
	useEffect(() => {
		if (tabOpen) publishHarnessItem(panelId, item);
	}, [tabOpen, panelId, item]);
	const name = commandName(command);
	const Trigger = elsewhere ? "span" : "button";
	const onDetails = (event: React.MouseEvent<HTMLElement>) => {
		// `detail` is 0 for a click from Enter or Space: the keyboard user is taken to the tab.
		if (asTab && openHarnessItem(item, { from: event.currentTarget, keyboard: event.detail === 0 })) return;
		onToggle();
	};
	return (
		<li className={`flex min-w-0 flex-col rounded-lg ${inFront || shown ? "bg-accent/10" : ""}`} data-active-row="" data-testid="harness-active-command" data-command-id={commandId} data-state={state}>
			<div className="flex min-h-6 min-w-0 items-center gap-2 px-2 max-sm:min-h-[44px] max-sm:gap-[12px] [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:gap-[12px]">
				<SubagentStateMark state={state} />
				<Tooltip aboveOnly disabled={shown || inFront} content={<CommandPreview command={command} projectId={projectId} taskId={taskId} received={received} />}>
					<Trigger
						type={elsewhere ? undefined : "button"}
						className="flex min-w-0 flex-1 items-center gap-2 self-stretch rounded-md text-start text-xs text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent enabled:hover:bg-fg/5"
						aria-label={elsewhere ? undefined : t("harnessCommand.outputLabel", { command: name })}
						aria-expanded={elsewhere || asTab ? undefined : shown}
						aria-current={inFront || undefined}
						onMouseDown={(event) => event.preventDefault()}
						onClick={elsewhere ? undefined : onDetails}
						data-testid={elsewhere ? undefined : "harness-command-details"}
					>
						<span className="hidden shrink-0 items-center gap-1 rounded-full bg-fg/10 px-2 py-px text-micro font-semibold text-fg-2 [@container(min-width:36rem)]:flex">
							<HarnessIcon name="terminal" className="size-3" />{t("harnessCommand.badge")}
						</span>
						<span className={`min-w-0 flex-1 ${shown ? "[overflow-wrap:anywhere]" : "truncate"} ${title ? "font-semibold" : "font-mono"}`} data-testid="harness-command-text">{name}</span>
						<span className="max-w-[45%] truncate text-fg-2" data-testid="harness-command-state">
							{elsewhere ? t("harnessSubagent.elsewhere") : state === "stopping" ? t("harnessSubagent.stopping") : <>{command.stuck && <span className="text-warning-strong">{t("harnessCommand.stuck")} · </span>}<Elapsed command={command} received={received} /></>}
						</span>
						{!elsewhere && <span className={SMALL_ACTION}>
							<HarnessIcon name={asTab ? tabIcon : "chevron-right"} className={`size-3.5 shrink-0 transition-transform ${shown ? "rotate-90" : ""}`} />
							<span className="hidden [@container(min-width:36rem)]:inline">{t("harness.toolOutput")}</span>
						</span>}
					</Trigger>
				</Tooltip>
				{!elsewhere && <StopCommandButton projectId={projectId} taskId={taskId} commandId={commandId} name={name} command={text} stopping={state === "stopping"} compact />}
			</div>
			{shown && (
				<div className="flex min-w-0 flex-col gap-2 px-3 pb-3 pt-1 text-sm" data-testid="harness-command-body">
					<ToolDetail {...item} />
				</div>
			)}
		</li>
	);
}

const END_WORDS = { stopped: "harnessCommand.stopped", "timed-out": "harnessCommand.timedOut", interrupted: "harnessCommand.interrupted" } as const satisfies Partial<Record<HarnessCommandPart["cause"], TranslationKey>>;

/** How it ended, for a screen reader's announcement. */
export function useCommandEndWords(): (part: Pick<HarnessCommandPart, "cause" | "exitCode">) => string {
	const t = useT();
	return ({ cause, exitCode }) => (cause === "exited" ? (exitCode === 0 ? t("harnessSubagent.done") : t("harness.toolExit", { code: String(exitCode ?? "?") })) : t(END_WORDS[cause]));
}

/** dev3 reminded the agent of what still runs: nothing for the user to do, so a line of plain text is all it gets. */
export const CommandsRunningRow = memo(function CommandsRunningRow({ part: { commands } }: { part: HarnessCommandsRunningPart }) {
	const t = useT();
	const [locale] = useLocale();
	return (
		<div className="min-w-0 pt-1 text-xs text-fg-3" data-testid="harness-commands-running">
			<p>{t.plural("harnessCommand.reminded", commands.length)}</p>
			<ul>
				{commands.map(({ commandId, command, title, elapsedMs }) => (
					<li key={commandId} className="flex min-w-0 gap-1.5">
						<span className="shrink-0 tabular-nums">{formatDuration(elapsedMs, locale, { whole: true })}</span>
						<span className={`min-w-0 truncate ${title ? "" : "font-mono"}`} title={visibleApprovalText(command)}>{commandName({ title, command })}</span>
					</li>
				))}
			</ul>
		</div>
	);
});

/** An ended background command, where the agent got its result or will: a tool call's card under a line that says what it was. */
export const CommandResultCard = memo(function CommandResultCard({ part, projectId, taskId }: { part: HarnessCommandPart; projectId: string; taskId: string }) {
	const t = useT();
	const { commandId, command, title, cause, exitCode, durationMs, output } = part;
	const args = useMemo(() => ({ command, background: true, ...(title ? { title } : {}) }), [command, title]);
	const ok = cause === "exited" && exitCode === 0;
	const result = useMemo(() => ({ text: output, isError: !ok, ...(exitCode !== undefined ? { exitCode } : {}), ...(durationMs !== undefined ? { durationMs } : {}) }), [output, ok, exitCode, durationMs]);
	return (
		<div className="flex min-w-0 flex-col gap-1" data-testid="harness-command-result" data-command-id={commandId} data-cause={cause}>
			<p className="text-xs text-fg-3">
				{t("harnessCommand.kind")}
				{(cause === "timed-out" || cause === "interrupted") && <span className="text-fg-2"> · {t(END_WORDS[cause])}</span>}
			</p>
			<ItemScopeContext.Provider value={null}>
				<ToolCard id={commandItemId(commandId)} name="bash" args={args} result={result} state={ok ? "done" : cause === "stopped" ? "aborted" : cause === "interrupted" ? "unfinished" : "failed"} projectId={projectId} taskId={taskId} />
			</ItemScopeContext.Provider>
		</div>
	);
});
