import { useEffect, useId, useMemo } from "react";
import { commandName } from "../../shared/background-command";
import type { HarnessActiveCommand, HarnessFailedCommand } from "../../shared/harness-conversation";
import { useT } from "../i18n";
import Tooltip from "../components/Tooltip";
import { ActiveCommandRow, CommandPreview, Elapsed, useCommandEndWords } from "./BackgroundCommands";
import { useCommandListMemory } from "./command-list-memory";
import { HarnessIcon } from "./HarnessIcon";
import { StopAllButton } from "./StopSubagentButton";
import { SubagentStateMark } from "./SubagentStateMark";

const ROW = "flex min-h-6 min-w-0 items-center gap-2 px-2 max-sm:min-h-[44px] max-sm:gap-[12px] [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:gap-[12px]";

function FailedCommandRow({ command }: { command: HarnessFailedCommand }) {
	const endWords = useCommandEndWords();
	return (
		<li className={ROW} data-testid="harness-failed-command" data-command-id={command.commandId}>
			<HarnessIcon name="triangle-alert" className="size-3.5 shrink-0 text-danger" />
			<Tooltip aboveOnly content={commandName(command)}><span className={`min-w-0 flex-1 text-xs text-fg [overflow-wrap:anywhere] ${command.title ? "font-semibold" : "font-mono"}`}>{commandName(command)}</span></Tooltip>
			<span className="shrink-0 text-xs text-danger">{endWords(command)}</span>
		</li>
	);
}

/**
 * The chat's running background commands, on one line whatever their number: a lone one with its own buttons, several
 * behind a line that names the one that needs a look, else the newest. A press opens the list, which stays as the user
 * left it. A failed one is named until they opened the list, and leaves it once they write (`failed`).
 */
export function CommandList({ commands, failed, projectId, taskId, openId, onToggle }: { commands: readonly HarnessActiveCommand[]; failed: readonly HarnessFailedCommand[]; projectId: string; taskId: string; openId: string | null; onToggle: (id: string) => () => void }) {
	const t = useT();
	const listId = useId();
	const received = useMemo(() => Date.now(), [commands]);
	const endWords = useCommandEndWords();
	const { open, seen, setOpen, see } = useCommandListMemory(taskId);
	const unseen = failed.filter(({ commandId }) => !seen.includes(commandId));
	const several = commands.length > 1 || unseen.length > 0 || (open && failed.length > 0);
	const listed = several && open;
	const failedIds = failed.map(({ commandId }) => commandId).join("\n");
	useEffect(() => {
		if (listed && failedIds) see(failedIds.split("\n"));
	}, [listed, failedIds, see]);
	const rows = commands.map((each) => (
		<ActiveCommandRow key={each.commandId} command={each} received={received} projectId={projectId} taskId={taskId} open={openId === each.commandId} onToggle={onToggle(each.commandId)} />
	));
	if (!several) return <ul className="flex min-h-0 shrink-0 flex-col" data-testid="harness-command-rows">{rows}</ul>;

	const bad = unseen[unseen.length - 1];
	const stuck = commands.filter((each) => each.stuck);
	const named = stuck[stuck.length - 1] ?? commands[commands.length - 1];
	const front = bad ?? named;
	const stoppable = commands.filter((each) => !each.elsewhere);
	const count = t.plural("harnessCommand.activeCount", commands.length);
	const trouble = bad ? [t.plural("harnessCommand.failedCount", unseen.length), unseen.length === 1 && endWords(bad)].filter(Boolean).join(" · ") : named.stuck ? t("harnessCommand.stuck") : null;
	return (
		<>
			<div className={`${ROW} shrink-0 !px-0`}>
				<Tooltip aboveOnly disabled={open} content={<CommandPreview key={front.commandId} command={front} received={received} others={[...unseen, ...commands].filter((each) => each !== front)} projectId={projectId} taskId={taskId} />}>
					<button
						type="button"
						aria-expanded={open}
						aria-controls={open ? listId : undefined}
						aria-label={open ? count : [count, commandName(front), trouble].filter(Boolean).join(", ")}
						className="flex min-w-0 flex-1 items-center gap-2 self-stretch rounded-lg px-2 text-start text-xs transition-colors hover:bg-fg/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/60 max-sm:gap-[12px] [@media(pointer:coarse)]:gap-[12px]"
						// The draft keeps the caret, as with the buttons beside it.
						onMouseDown={(event) => event.preventDefault()}
						onClick={() => setOpen(!open)}
						data-testid="harness-command-list-toggle"
					>
						{bad && !open ? <HarnessIcon name="triangle-alert" className="size-3.5 shrink-0 text-danger" /> : <SubagentStateMark state="running" />}
						<span className="flex shrink-0 items-center gap-1 rounded-full bg-fg/10 px-2 py-px text-micro font-semibold text-fg-2">
							<HarnessIcon name="terminal" className="size-3 shrink-0" />
							<span className={open ? "" : "hidden [@container(min-width:44rem)]:inline"}>{count}</span>
							{!open && <span className="tabular-nums [@container(min-width:44rem)]:hidden">{commands.length}</span>}
						</span>
						{open ? <span className="flex-1" /> : (
							<>
								<span className={`min-w-0 flex-1 truncate text-fg ${front.title ? "font-semibold" : "font-mono"}`} data-testid="harness-command-front">{commandName(front)}</span>
								<span className="shrink-0 text-fg-2" data-testid="harness-command-front-state">
									{trouble && <span className={bad ? "font-medium text-danger" : "text-warning-strong"}>{trouble}</span>}
									{!bad && <span className={trouble ? "hidden [@container(min-width:30rem)]:inline" : ""}>{trouble && " · "}{named.state === "stopping" ? t("harnessSubagent.stopping") : <Elapsed command={named} received={received} />}</span>}
								</span>
							</>
						)}
						<HarnessIcon name="chevron-right" className={`size-3.5 shrink-0 text-fg-2 transition-transform duration-150 motion-reduce:transition-none ${open ? "rotate-90" : ""}`} />
					</button>
				</Tooltip>
				{open && stoppable.length > 1 && <span className="flex shrink-0 pe-2"><StopAllButton projectId={projectId} taskId={taskId} what="commands" stopping={stoppable.every((each) => each.state === "stopping")} /></span>}
			</div>
			{open && (
				<ul id={listId} className="flex min-h-0 flex-col gap-px overflow-y-auto overscroll-contain" tabIndex={-1} data-testid="harness-command-rows">
					{failed.map((each) => <FailedCommandRow key={each.commandId} command={each} />)}
					{rows}
				</ul>
			)}
		</>
	);
}
