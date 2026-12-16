import type { ReactNode, SyntheticEvent } from "react";
import { AGENT_REQUEST_DIALOG_ATTR, noteAgentRequestInput } from "../user-input-activity";

const claim = (e: SyntheticEvent) => noteAgentRequestInput(e.nativeEvent);

/**
 * Wraps a dialog an agent raised, so keys and clicks that answer it never count as the
 * user working elsewhere. The attribute covers its own DOM; React's capture handlers
 * cover pickers it portals out to `body`. `active={false}` renders the same tree inert.
 */
export default function AgentRequestDialogScope({ active = true, children }: { active?: boolean; children: ReactNode }) {
	if (!active) return <div className="contents">{children}</div>;
	return (
		<div
			className="contents"
			{...{ [AGENT_REQUEST_DIALOG_ATTR]: "" }}
			onPointerDownCapture={claim}
			onKeyDownCapture={claim}
			onInputCapture={claim}
		>
			{children}
		</div>
	);
}
