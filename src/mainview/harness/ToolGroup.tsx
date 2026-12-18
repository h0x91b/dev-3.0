import { type ReactNode, useContext, useId, useState } from "react";
import { useT } from "../i18n";
import { OpenToolsContext, type ToolState } from "./HarnessBlocks";
import { ItemScopeContext, scopedItemId } from "./item-tabs";
import { TOUCH_TARGET } from "./touch-target";

/** Status dots past this many say nothing more than the count beside them. */
const MAX_DOTS = 12;

const DOT_CLASS: Record<ToolState, string> = {
	done: "bg-fg-muted/60",
	failed: "bg-danger",
	running: "bg-accent motion-safe:animate-pulse",
	unfinished: "ring-1 ring-inset ring-fg-muted",
	"not-run": "ring-1 ring-inset ring-fg-muted",
};

export interface ToolGroupCall {
	id: string;
	state: ToolState;
	node: ReactNode;
}

/**
 * Consecutive tool calls of one step, folded under one line (direction C): "4 tool calls · 1 failed".
 * It stays open while its turn runs, while a call needs a look (failed, running, cut short, held back) or is
 * open inline; a settled step folds. The rows stay mounted when folded, so an open dock tab keeps following.
 */
export function ToolGroup({ calls, active }: { calls: readonly ToolGroupCall[]; active: boolean }) {
	const t = useT();
	const bodyId = useId();
	const scope = useContext(ItemScopeContext);
	const shared = useContext(OpenToolsContext);
	const [chosen, setChosen] = useState<boolean | null>(null);
	const failed = calls.filter((call) => call.state === "failed").length;
	const running = calls.filter((call) => call.state === "running").length;
	const needsLook = calls.some((call) => call.state !== "done");
	const openInline = shared !== null && calls.some((call) => shared.open.has(scopedItemId(scope, call.id)));
	const open = chosen ?? (active || needsLook || openInline);
	const summary = [
		t.plural("harness.toolGroupCalls", calls.length),
		...(failed ? [t.plural("harness.toolGroupFailed", failed)] : []),
		...(running ? [t.plural("harness.toolGroupRunning", running)] : []),
	].join(" · ");
	return (
		<div className="min-w-0" data-testid="harness-tool-group" data-open={open || undefined}>
			<button
				type="button"
				aria-expanded={open}
				aria-controls={bodyId}
				onClick={() => setChosen(!open)}
				className={`-mx-1 flex min-h-7 max-w-full items-center gap-2 rounded-md px-1 text-xs text-fg-3 hover:text-fg-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${TOUCH_TARGET}`}
				data-testid="harness-tool-group-toggle"
			>
				<svg viewBox="0 0 16 16" aria-hidden="true" className={`size-3 shrink-0 transition-transform ${open ? "rotate-90" : ""}`} fill="none" stroke="currentColor" strokeWidth="1.5">
					<path d="M6 4l4 4-4 4" />
				</svg>
				<span aria-hidden="true" className="flex shrink-0 items-center gap-0.5">
					{calls.slice(0, MAX_DOTS).map((call) => (
						<span key={call.id} className={`size-1.5 rounded-full ${DOT_CLASS[call.state]}`} />
					))}
				</span>
				<span className="min-w-0 truncate tabular-nums">{summary}</span>
			</button>
			{/* No display class while hidden: Tailwind's `flex` would override the attribute. */}
			<div id={bodyId} hidden={!open} className={open ? "mt-1.5 flex flex-col gap-2" : undefined} data-testid="harness-tool-group-body">
				{calls.map((call) => call.node)}
			</div>
		</div>
	);
}
