import { useLayoutEffect, useRef, useState } from "react";
import type { HarnessActiveCommand, HarnessActiveSubagent, HarnessFailedCommand } from "../../shared/harness-conversation";
import { harnessOwnerTaskId } from "../../shared/harness-chats";
import { plainRefs } from "../../shared/task-refs";
import { TaskRefText } from "../components/TaskRefText";
import { useT } from "../i18n";
import { SubagentAwsSignIn } from "./AwsSignIn";
import type { SharedRow } from "./ChatStack";
import { CommandList, useCommandLine } from "./CommandList";
import { useDockTabIcon } from "../task-panels/dock-store";
import { HARNESS_COLUMN } from "./column";
import { HarnessIcon } from "./HarnessIcon";
import { childItemId, itemPanelId, openHarnessItem, useItemInFront, useItemTabsAvailable } from "./item-tabs";
import { SMALL_ACTION } from "./small-action";
import { StopAllButton, StopSubagentButton } from "./StopSubagentButton";
import { SubagentStateMark } from "./SubagentStateMark";
import { activeSubagentItem, ForkMark, SubagentDetail } from "./SubagentCard";
import { RouteSummary, ROLE_NAME } from "./subagent-roles";
import { SUBAGENT_STATE } from "./subagent-words";

const STATE_TONE = { setup: "text-fg-3", choosing: "text-warning-strong", queued: "text-fg-3", running: "text-fg-2", approval: "text-warning-strong", "aws-sign-in": "text-warning-strong", stopping: "text-fg-3" } as const;

function SubagentRow({ child, projectId, taskId, open, onToggle }: { child: HarnessActiveSubagent; projectId: string; taskId: string; open: boolean; onToggle: () => void }) {
	const t = useT();
	const { subagentId, label, role, own, fork, state, elsewhere, route } = child;
	const asTab = useItemTabsAvailable(taskId);
	const tabIcon = useDockTabIcon();
	const itemId = childItemId(subagentId);
	const inFront = useItemInFront(taskId, itemPanelId(taskId, itemId)) && asTab;
	const shown = open && !asTab;
	const item = activeSubagentItem(child, projectId, taskId);
	const onDetails = (event: React.MouseEvent<HTMLButtonElement>) => {
		// `detail` is 0 for a click from Enter or Space: the keyboard user is taken to the tab.
		if (asTab && openHarnessItem({ ...item, id: itemId, kind: "subagent", callId: item.id }, { from: event.currentTarget, keyboard: event.detail === 0 })) return;
		onToggle();
	};
	return (
		<li className={`flex min-w-0 flex-col rounded-lg ${inFront || shown ? "bg-accent/10" : ""}`} data-active-row="" data-testid="harness-active-subagent" data-subagent-id={subagentId} data-state={state}>
			<div className="flex min-h-7 min-w-0 items-center gap-2 px-2 max-sm:min-h-[44px] max-sm:gap-[12px] [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:gap-[12px]">
				<SubagentStateMark state={state} />
				{/* One line; in a narrow pane the role and status go under the task. */}
				<div className="flex min-w-0 flex-1 flex-col [@container(min-width:36rem)]:flex-row [@container(min-width:36rem)]:items-center [@container(min-width:36rem)]:gap-2">
					<span className="min-w-0 truncate text-xs font-semibold text-fg [@container(min-width:36rem)]:order-2 [@container(min-width:36rem)]:flex-1" title={plainRefs(label)} data-testid="harness-active-label"><TaskRefText text={label} contextProjectId={projectId} taskId={harnessOwnerTaskId(taskId)} pathLinks={false} /></span>
					<span className="flex min-w-0 items-center gap-1.5 text-micro [@container(min-width:36rem)]:contents">
						<span className="max-w-40 shrink-0 truncate text-agent [@container(min-width:36rem)]:order-1 [@container(min-width:36rem)]:rounded-full [@container(min-width:36rem)]:bg-agent/15 [@container(min-width:36rem)]:px-2 [@container(min-width:36rem)]:py-px [@container(min-width:36rem)]:font-semibold" data-testid="harness-active-role" title={own?.name}>{own?.name ?? t(role === "reviewer" ? "subagentRoles.builtInReviewer" : ROLE_NAME[role])}</span>
						{fork && <ForkMark className="[@container(min-width:36rem)]:order-1" />}
						<span aria-hidden="true" className="text-fg-muted [@container(min-width:36rem)]:hidden">·</span>
						{route && <RouteSummary route={route} className="min-w-0 truncate text-fg-3 [@container(min-width:36rem)]:order-3 [@container(min-width:36rem)]:max-w-[45%] [@container(min-width:36rem)]:text-xs" />}
						{route && <span aria-hidden="true" className="text-fg-muted [@container(min-width:36rem)]:hidden">·</span>}
						<span className={`${state === "choosing" ? "min-w-0" : "shrink-0"} truncate [@container(min-width:36rem)]:order-4 [@container(min-width:36rem)]:text-xs ${STATE_TONE[state]}`} data-testid="harness-active-state">
							{t(elsewhere ? "harnessSubagent.elsewhere" : SUBAGENT_STATE[state])}
						</span>
					</span>
				</div>
				<button
					type="button"
					className={SMALL_ACTION}
					aria-label={t("harnessSubagent.detailsLabel", { label: plainRefs(label) })}
					aria-expanded={asTab ? undefined : shown}
					aria-current={inFront || undefined}
					title={t("harnessSubagent.details")}
					onMouseDown={(event) => event.preventDefault()}
					onClick={onDetails}
					data-testid="harness-active-details"
				>
					<HarnessIcon name={asTab ? tabIcon : "chevron-right"} className={`size-3.5 shrink-0 transition-transform ${shown ? "rotate-90" : ""}`} />
					<span className="hidden [@container(min-width:36rem)]:inline">{t("harnessSubagent.details")}</span>
				</button>
				{!elsewhere && <StopSubagentButton projectId={projectId} taskId={taskId} subagentId={subagentId} label={label} stopping={state === "stopping"} compact />}
			</div>
			{state === "aws-sign-in" && !elsewhere && (
				<div className="px-2 pb-2"><SubagentAwsSignIn projectId={projectId} taskId={taskId} runId={subagentId} /></div>
			)}
			{shown && (
				<div className="flex min-w-0 flex-col gap-3 px-3 pb-3 pt-1 text-sm" data-testid="harness-active-body">
					<SubagentDetail {...item} fill={false} />
				</div>
			)}
		</li>
	);
}

const NO_COMMANDS: readonly HarnessActiveCommand[] = [];
const NO_FAILED: readonly HarnessFailedCommand[] = [];

/**
 * What still runs beside the conversation, its subagents and its background commands, between it and the message box
 * whatever the reader scrolled to. Several commands are one line until the user opens it. One that ends leaves at once:
 * its result is in the conversation. `tight`: a decision is docked above and needs the height.
 */
export function SubagentStrip({ active, commands = NO_COMMANDS, failed = NO_FAILED, projectId, taskId, tight, sharedRow, onEmpty }: { active: readonly HarnessActiveSubagent[]; commands?: readonly HarnessActiveCommand[]; failed?: readonly HarnessFailedCommand[]; projectId: string; taskId: string; tight: boolean; sharedRow?: SharedRow; onEmpty: () => void }) {
	const t = useT();
	const [openId, setOpenId] = useState<string | null>(null);
	const root = useRef<HTMLElement>(null);
	/** The control that holds focus, and where: a row that leaves hands it to the row now in its place. */
	const held = useRef<{ testId: string; index: number } | null>(null);
	const ids = [...active.map((child) => child.subagentId), ...commands.map((each) => each.commandId)].join("\n");
	useLayoutEffect(() => {
		const from = held.current;
		if (!from || (document.activeElement && document.activeElement !== document.body)) return;
		const rows = root.current?.querySelectorAll<HTMLElement>("[data-active-row]");
		const row = rows?.[Math.min(from.index, rows.length - 1)];
		const next = row?.querySelector<HTMLElement>(`[data-testid="${from.testId}"]`) ?? row?.querySelector<HTMLElement>("button") ?? root.current?.querySelector<HTMLElement>("button");
		if (next) return next.focus({ preventScroll: true });
		held.current = null;
		onEmpty();
	}, [ids, onEmpty]);
	const inlineOpen = openId !== null && ids.split("\n").includes(openId);
	const closed = useCommandLine(taskId, commands, failed);
	const line = active.length === 0 && commands.length > 0 && !inlineOpen && !closed.listed;
	const onLine = sharedRow?.onLine;
	useLayoutEffect(() => onLine?.(line), [onLine, line]);
	const shared = line && !!sharedRow?.shared;
	if (active.length + commands.length === 0) return null;
	const children = active.filter((child) => !child.elsewhere);
	const toggle = (id: string) => () => setOpenId((current) => (current === id ? null : id));
	const choosing = active.filter((child) => child.state === "choosing").length;
	const signingIn = active.filter((child) => child.state === "aws-sign-in").length;
	const working = active.length - choosing - signingIn;
	const atWork = [working > 0 && t.plural("harnessSubagent.activeCount", working), signingIn > 0 && t.plural("harnessSubagent.signingInCount", signingIn), choosing > 0 && t.plural("harnessSubagent.choosingCount", choosing)].filter(Boolean).join(" · ");
	return (
		<section
			ref={root}
			aria-label={t(commands.length === 0 ? "harnessSubagent.active" : "harnessCommand.active")}
			className={shared ? "flex min-w-[20rem] flex-1 flex-col" : `${HARNESS_COLUMN} flex min-h-0 shrink-0 flex-col pt-1.5 ${inlineOpen ? "max-h-[55%]" : tight ? "max-h-[18%]" : "max-h-[34%]"}`}
			onFocus={(event) => {
				const row = event.target.closest("[data-active-row]");
				held.current = { testId: event.target.dataset.testid ?? "", index: row ? [...(root.current?.querySelectorAll("[data-active-row]") ?? [])].indexOf(row) : 0 };
			}}
			onBlur={(event) => {
				const from = event.target;
				// A removed control is gone by now; one the user left is not.
				queueMicrotask(() => {
					if (from.isConnected && !root.current?.contains(document.activeElement)) held.current = null;
				});
			}}
			data-testid="harness-subagent-strip"
			data-chat-edge="frame"
		>
			<div className={`flex min-h-0 flex-col rounded-[0.625rem] border p-px [container-type:inline-size] [&_.raised-action]:h-6 ${active.length ? "border-agent/35 bg-agent/5" : "border-edge bg-raised/50"}`}>
				{active.length > 1 && (
					<div className="flex min-h-7 shrink-0 items-center gap-2 px-2 max-sm:min-h-[44px] [@media(pointer:coarse)]:min-h-[44px]">
						<HarnessIcon name="bot" className="size-3.5 shrink-0 text-agent" />
						<h3 className="min-w-0 flex-1 truncate text-xs font-semibold text-fg-2">{atWork}</h3>
						{children.length > 1 && <StopAllButton projectId={projectId} taskId={taskId} what="subagents" stopping={children.every((each) => each.state === "stopping")} />}
					</div>
				)}
				{active.length > 0 && <ul className="flex min-h-0 flex-col gap-px overflow-y-auto overscroll-contain" tabIndex={-1} data-testid="harness-subagent-rows">
					{active.map((child) => (
						<SubagentRow key={child.subagentId} child={child} projectId={projectId} taskId={taskId} open={openId === child.subagentId} onToggle={toggle(child.subagentId)} />
					))}
				</ul>}
				{commands.length > 0 && <CommandList commands={commands} failed={failed} projectId={projectId} taskId={taskId} lean={shared} openId={openId} onToggle={toggle} />}
			</div>
		</section>
	);
}
