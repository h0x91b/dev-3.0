import { memo, useEffect, useMemo, useState } from "react";
import { commandName } from "../../shared/background-command";
import type { HarnessActiveCommand, HarnessCommandPart, HarnessCommandsRunningPart } from "../../shared/harness-conversation";
import { type TranslationKey, useLocale, useT } from "../i18n";
import { visibleApprovalText } from "../../shared/visible-text";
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
function useCommandTail(projectId: string, taskId: string, commandId: string, wanted: boolean): string {
	const [tail, setTail] = useState("");
	useEffect(() => {
		if (!wanted) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let current = true;
		const read = async () => {
			// A failed read is no news: the next one may get through.
			const output = await api.request.getHarnessCommandOutput({ projectId, taskId, commandId }).then((reply) => reply.output, () => undefined);
			if (!current || output === null) return;
			if (output !== undefined) setTail(output);
			timer = setTimeout(read, OUTPUT_POLL_MS);
		};
		void read();
		return () => {
			current = false;
			clearTimeout(timer);
		};
	}, [projectId, taskId, commandId, wanted]);
	return tail;
}

/** Counts on from what the host said, on this page's own clock: a phone's may be minutes off. */
export function Elapsed({ command }: { command: HarnessActiveCommand }) {
	const [locale] = useLocale();
	const began = useMemo(() => performance.now() - command.elapsedMs, [command]);
	const [now, setNow] = useState(() => performance.now());
	useEffect(() => {
		const timer = setInterval(() => setNow(performance.now()), 1_000);
		return () => clearInterval(timer);
	}, []);
	return <time className="tabular-nums" data-testid="harness-command-elapsed">{formatDuration(Math.max(0, now - began), locale, { whole: true })}</time>;
}

export function ActiveCommandRow({ command, projectId, taskId, lean, open, onToggle }: { command: HarnessActiveCommand; projectId: string; taskId: string; /** One line at any width: what it is gives way to its name. */ lean: boolean; open: boolean; onToggle: () => void }) {
	const t = useT();
	const { commandId, command: text, title, state, elsewhere } = command;
	const itemId = commandItemId(commandId);
	const panelId = itemPanelId(taskId, itemId);
	const asTab = useItemTabsAvailable(taskId);
	const tabIcon = useDockTabIcon();
	const tabOpen = useItemTabOpen(taskId, panelId);
	const inFront = useItemInFront(taskId, panelId) && asTab;
	const shown = open && !asTab;
	const tail = useCommandTail(projectId, taskId, commandId, (tabOpen || shown) && !elsewhere);
	const item = useMemo<ToolCardProps>(() => ({ id: itemId, name: "bash", args: { command: text, background: true, ...(title ? { title } : {}) }, state: "running", tail, projectId, taskId }), [itemId, text, title, tail, projectId, taskId]);
	useEffect(() => {
		if (tabOpen) publishHarnessItem(panelId, item);
	}, [tabOpen, panelId, item]);
	const name = commandName(command);
	const onDetails = (event: React.MouseEvent<HTMLButtonElement>) => {
		// `detail` is 0 for a click from Enter or Space: the keyboard user is taken to the tab.
		if (asTab && openHarnessItem(item, { from: event.currentTarget, keyboard: event.detail === 0 })) return;
		onToggle();
	};
	return (
		<li className={`flex min-w-0 flex-col rounded-lg ${inFront || shown ? "bg-accent/10" : ""}`} data-active-row="" data-testid="harness-active-command" data-command-id={commandId} data-state={state}>
			<div className="flex min-h-7 min-w-0 items-center gap-2 px-2 max-sm:min-h-[44px] max-sm:gap-[12px] [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:gap-[12px]">
				<SubagentStateMark state={state} />
				<div className={`flex min-w-0 flex-1 ${lean ? "items-center gap-2" : "flex-col [@container(min-width:36rem)]:flex-row [@container(min-width:36rem)]:items-center [@container(min-width:36rem)]:gap-2"}`}>
					<span className={`min-w-0 truncate text-xs text-fg ${title ? "font-semibold" : "font-mono"} ${lean ? "flex-1" : ""} [@container(min-width:36rem)]:order-2 [@container(min-width:36rem)]:flex-1`} title={text} data-testid="harness-command-text">{name}</span>
					<span className={`flex items-center gap-1.5 text-fg-2 ${lean ? "shrink-0 text-xs" : "min-w-0 text-micro"} [@container(min-width:36rem)]:contents`}>
						<span className={`${lean ? "hidden [@container(min-width:36rem)]:flex" : "flex"} shrink-0 items-center gap-1 [@container(min-width:36rem)]:order-1 [@container(min-width:36rem)]:rounded-full [@container(min-width:36rem)]:bg-fg/10 [@container(min-width:36rem)]:px-2 [@container(min-width:36rem)]:py-px [@container(min-width:36rem)]:font-semibold`}>
							<HarnessIcon name="terminal" className="size-3 shrink-0" />
							{t("harnessCommand.badge")}
						</span>
						{!lean && <span aria-hidden="true" className="text-fg-muted [@container(min-width:36rem)]:hidden">·</span>}
						<span className="min-w-0 truncate text-fg-2 [@container(min-width:36rem)]:order-3 [@container(min-width:36rem)]:shrink-0 [@container(min-width:36rem)]:text-xs" data-testid="harness-command-state">
							{elsewhere ? t("harnessSubagent.elsewhere") : state === "stopping" ? t("harnessSubagent.stopping") : <>{command.stuck && <span className="text-warning-strong">{t("harnessCommand.stuck")} · </span>}<Elapsed command={command} /></>}
						</span>
					</span>
				</div>
				{!elsewhere && (
					<>
						<button
							type="button"
							className={SMALL_ACTION}
							aria-label={t("harnessCommand.outputLabel", { command: name })}
							aria-expanded={asTab ? undefined : shown}
							aria-current={inFront || undefined}
							title={t("harness.toolOutput")}
							onMouseDown={(event) => event.preventDefault()}
							onClick={onDetails}
							data-testid="harness-command-details"
						>
							<HarnessIcon name={asTab ? tabIcon : "chevron-right"} className={`size-3.5 shrink-0 transition-transform ${shown ? "rotate-90" : ""}`} />
							<span className="hidden [@container(min-width:36rem)]:inline">{t("harness.toolOutput")}</span>
						</button>
						<StopCommandButton projectId={projectId} taskId={taskId} commandId={commandId} name={name} command={text} stopping={state === "stopping"} compact />
					</>
				)}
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
