import { createContext, type RefObject, useEffect, useRef, useState } from "react";
import { ABORTABLE_TOOLS } from "../../shared/harness-conversation";
import { api } from "../rpc";
import { toast } from "../toast";
import { useT } from "../i18n";
import Tooltip from "../components/Tooltip";
import { HarnessIcon } from "./HarnessIcon";
import { SMALL_ACTION } from "./small-action";

/** The running turn's id, set by the view around that turn's own message only: a stored message's rows get no Abort. */
export const ToolAbortRunContext = createContext<string | null>(null);

const FLAT = "flex h-7 shrink-0 select-none items-center gap-1 rounded-md px-1.5 text-xs font-medium text-fg-3 transition-[color,background-color,transform] duration-150 [transition-timing-function:cubic-bezier(0.2,0,0,1)] hover:bg-danger/10 hover:text-danger-strong focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent active:scale-[0.96] aria-disabled:cursor-default aria-disabled:bg-transparent aria-disabled:text-fg-muted aria-disabled:active:scale-100 max-sm:min-w-[44px] max-sm:justify-center max-sm:h-[44px] [@media(pointer:coarse)]:h-[44px] [@media(pointer:coarse)]:min-w-[44px] [@media(pointer:coarse)]:justify-center";

/** Which live call one Abort stops: the turn, the call, and for a call a subagent made, that child. */
export interface ToolAbortTarget {
	runId: string;
	toolCallId: string;
	subagentId?: string;
}

export function canAbortTool(name: string): boolean {
	return ABORTABLE_TOOLS.has(name);
}

/**
 * Stops one running call and nothing else: the row turns "Aborted" when the call's result arrives. A call that
 * already ended says so and the control goes; any other refusal says why and points at Stop.
 */
export function AbortToolButton({ projectId, taskId, target, summary, returnFocusTo }: { projectId: string; taskId: string; target: ToolAbortTarget; summary: string; returnFocusTo?: RefObject<HTMLElement | null> }) {
	const t = useT();
	const [phase, setPhase] = useState<"idle" | "aborting" | "gone">("idle");
	const sent = useRef(false);
	// A removed element fires no blur: focus held at removal goes back to the row, never to the page.
	const focused = useRef(false);
	const gone = phase === "gone";
	useEffect(() => {
		if (gone) return;
		return () => {
			if (focused.current) returnFocusTo?.current?.focus({ preventScroll: true });
		};
	}, [gone, returnFocusTo]);
	if (gone) return null;
	const onClick = async (event: React.MouseEvent<HTMLButtonElement>) => {
		event.stopPropagation();
		if (sent.current) return;
		sent.current = true;
		setPhase("aborting");
		try {
			const { outcome } = await api.request.abortHarnessToolCall({ projectId, taskId, ...target });
			if (outcome === "aborting") return;
			if (outcome === "not-running" || outcome === "stale") {
				toast.info(t("harness.abortToolFinished"));
				setPhase("gone");
				return;
			}
			toast.error(t(outcome === "ambiguous" ? "harness.abortToolAmbiguous" : "harness.abortToolUnsupported"));
		} catch (err) {
			toast.error(t("harness.abortToolFailed", { error: String((err as Error)?.message ?? err) }));
		}
		sent.current = false;
		setPhase("idle");
	};
	const aborting = phase === "aborting";
	return (
		<>
		<Tooltip content={aborting ? t("harness.abortingTool") : t("harness.abortTool")} detail={aborting ? undefined : t("harness.abortToolHint")}>
			<button
				type="button"
				onClick={(event) => void onClick(event)}
				onFocus={() => (focused.current = true)}
				onBlur={() => (focused.current = false)}
				aria-disabled={aborting || undefined}
				aria-label={aborting ? t("harness.abortingTool") : t("harness.abortToolLabel", { summary })}
				className={target.subagentId ? SMALL_ACTION : FLAT}
				data-testid="harness-tool-abort"
				data-phase={phase}
			>
				{aborting ? (
					<span aria-hidden="true" className="size-3 shrink-0 rounded-full border-2 border-fg-muted border-t-transparent motion-safe:animate-spin" />
				) : (
					<HarnessIcon name="circle-stop" className="size-3.5 shrink-0" />
				)}
				<span className="max-sm:sr-only">{aborting ? t("harness.abortingTool") : t("harness.abortTool")}</span>
			</button>
		</Tooltip>
		<span role="status" className="sr-only">{aborting ? t("harness.abortingTool") : ""}</span>
		</>
	);
}
