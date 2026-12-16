import { createContext, useContext, type ReactNode, type SyntheticEvent } from "react";
import { AGENT_REQUEST_DIALOG_ATTR, noteAgentRequestInput } from "../user-input-activity";

const claim = (e: SyntheticEvent) => noteAgentRequestInput(e.nativeEvent);
const MARK = { [AGENT_REQUEST_DIALOG_ATTR]: "" } as const;
const InsideAgentRequestDialog = createContext(false);

/**
 * Wraps a dialog an agent raised, so keys and clicks that answer it never count as the
 * user working elsewhere. The attribute covers its own DOM; React's capture handlers
 * and the marker `useOverlayLayer` stamps cover pickers it portals out to `body`. `active={false}` renders the same tree inert.
 */
export default function AgentRequestDialogScope({ active = true, children }: { active?: boolean; children: ReactNode }) {
	return (
		<InsideAgentRequestDialog.Provider value={active}>
			{active ? (
				<div className="contents" {...MARK} onPointerDownCapture={claim} onKeyDownCapture={claim} onInputCapture={claim}>
					{children}
				</div>
			) : <div className="contents">{children}</div>}
		</InsideAgentRequestDialog.Provider>
	);
}

/**
 * Whether this component renders inside an agent's dialog. `useOverlayLayer` marks its
 * portalled panel with it, so a key a window-level handler stops before React (Escape
 * closing a picker) is still an answer, not work.
 */
export function useInsideAgentRequestDialog(): boolean {
	return useContext(InsideAgentRequestDialog);
}
