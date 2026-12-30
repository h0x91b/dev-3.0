import type { HarnessSubagentState } from "../../shared/harness-conversation";
import { HarnessIcon } from "./HarnessIcon";

/** What a subagent at work is doing, as the small mark before its words. */
export function SubagentStateMark({ state }: { state: HarnessSubagentState }) {
	if (state === "approval" || state === "aws-sign-in") return <HarnessIcon name="lock-keyhole" className="size-3.5 shrink-0 text-warning-strong" />;
	if (state === "choosing") return <HarnessIcon name="bell" className="size-3.5 shrink-0 text-warning-strong" />;
	if (state === "queued" || state === "setup") return <span aria-hidden="true" className="mx-px size-3 shrink-0 rounded-full border-2 border-dashed border-fg-muted" />;
	return <span aria-hidden="true" className={`mx-px size-3 shrink-0 rounded-full border-2 motion-safe:animate-spin ${state === "stopping" ? "border-fg-muted/30 border-t-fg-muted" : "border-accent/25 border-t-accent"}`} />;
}
