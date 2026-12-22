import { type MutableRefObject, useEffect, useRef, useState } from "react";
import type { HarnessThinkingLevel } from "../../shared/harness-conversation";

/** How long a pick may wait for its saved level before the saved one shows again (a failed save). */
export const PENDING_EFFORT_MS = 3000;

/**
 * The effort a control shows and steps from. The saved level comes back over RPC; until it does the last pick leads,
 * or held keys would step from a stale level and lose steps. `latest` already holds a pick React has not rendered.
 */
export function usePendingEffort(saved: HarnessThinkingLevel | null): {
	current: HarnessThinkingLevel | null;
	latest: MutableRefObject<HarnessThinkingLevel | null>;
	pick: (level: HarnessThinkingLevel | null) => boolean;
} {
	const [pending, setPending] = useState<{ level: HarnessThinkingLevel | null } | null>(null);
	useEffect(() => {
		if (pending && pending.level === saved) setPending(null);
	}, [pending, saved]);
	useEffect(() => {
		if (!pending) return;
		const giveUp = setTimeout(() => setPending(null), PENDING_EFFORT_MS);
		return () => clearTimeout(giveUp);
	}, [pending]);
	const current = pending ? pending.level : saved;
	const latest = useRef(current);
	latest.current = current;
	const pick = (level: HarnessThinkingLevel | null) => {
		if (level === latest.current) return false;
		latest.current = level;
		setPending({ level });
		return true;
	};
	return { current, latest, pick };
}
